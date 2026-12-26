# A scoped stdio client per operation. No global daemon, ports or checkout-provided launch strings.
import urllib.parse

SERVERS = {
    "cpp": ["clangd", "--background-index=false", "--enable-config=false"],
    "python": ["pyright-langserver", "--stdio"],
    "go": ["gopls", "serve"],
    "rust": ["rust-analyzer"],
    "typescript": ["typescript-language-server", "--stdio"],
}
LANGUAGES = {"py": "python", "go": "go", "rs": "rust", "ts": "typescript", "tsx": "typescript",
             "js": "typescript", "jsx": "typescript", "c": "cpp", "cc": "cpp", "cpp": "cpp",
             "h": "cpp", "hpp": "cpp", "cxx": "cpp"}


def location(uri):
    address = urllib.parse.urlparse(uri)
    require(address.scheme == "file" and not address.netloc, "Not a workspace file")
    return str(rel(str(Path(urllib.parse.unquote(address.path)).relative_to(ROOT))).relative_to(ROOT))


class Language:
    def __init__(self, argv):
        self.proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.DEVNULL, start_new_session=True)
        self.diagnostics = {}
        self.sequence = 0

    def send(self, **msg):
        data = json.dumps(dict(msg, jsonrpc="2.0")).encode()
        self.proc.stdin.write(("Content-Length: %d\r\n\r\n" % len(data)).encode() + data)
        self.proc.stdin.flush()

    def receive(self):
        length = 0
        while True:
            line = self.proc.stdout.readline(4096)
            require(line, "Language server closed its output")
            if not line.strip():
                break
            if line.lower().startswith(b"content-length:"):
                length = int(line.split(b":")[1])
        require(0 < length <= 8 * MAX, "Unexpected LSP response size")
        msg = json.loads(self.proc.stdout.read(length))
        if msg.get("method") == "textDocument/publishDiagnostics":
            self.diagnostics[msg["params"]["uri"]] = msg["params"]["diagnostics"]
        if "method" in msg and "id" in msg:
            if msg["method"] == "workspace/configuration":
                self.send(id=msg["id"], result=[None for item in msg["params"]["items"]])
            elif msg["method"] in ("client/registerCapability", "window/workDoneProgress/create"):
                self.send(id=msg["id"], result=None)
            else:
                self.send(id=msg["id"], error=dict(code=-32601, message="Unsupported request"))
        return msg

    def request(self, method, params):
        self.sequence += 1
        self.send(method=method, params=params, id=self.sequence)
        while True:
            msg = self.receive()
            if "method" not in msg and msg.get("id") == self.sequence:
                require("error" not in msg, str(msg.get("error")))
                return msg.get("result")

    def close(self):
        try:
            os.killpg(self.proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        self.proc.wait()


def deadline(*_):
    raise TimeoutError("Language server did not answer in time")


def language_tool(name):
    # PATH can include the workspace, including relative entries or symlinks.
    found = shutil.which(name)
    if not found:
        return None
    candidate = Path(found).absolute()
    for location in (candidate, candidate.resolve()):
        if ROOT == location or ROOT in location.parents:
            return None
    return str(candidate)


def language(req):
    path = rel(req["path"])
    kind = LANGUAGES.get(path.suffix[1:].lower())
    require(kind in SERVERS, "No language server for this extension")
    version, data = read_version(path)
    require(version, "Save the file first")
    uri = path.as_uri()
    document = dict(uri=uri)
    position = dict(line=max(int(req.get("line") or 1)-1, 0), character=max(int(req.get("column") or 1)-1, 0))
    lang = "c" if path.suffix == ".c" else "javascript" if path.suffix in (".js", ".jsx") else kind
    method = req["method"]
    require(method in ("definition", "references", "hover", "completion", "documentSymbol", "diagnostics",
                       "signatureHelp", "workspaceSymbol", "rename"), "Unknown LSP method")
    argv = SERVERS[kind]
    # TypeScript 7 ships its own stdio server. Only resolve a trusted toolchain
    # from PATH — never execute checkout-provided binaries from the workspace.
    if kind == "typescript":
        compiler = language_tool("tsc")
        if compiler:
            try:
                version_line = run([compiler, "--version"], timeout=3, limit=256).decode()
                if re.search(r"\bVersion (?:[7-9]|[1-9]\d+)\.", version_line):
                    argv = [compiler, "--lsp", "--stdio"]
            except (ValueError, OSError, subprocess.TimeoutExpired):
                pass
    server = language_tool(argv[0])
    require(server, "Language server unavailable outside the workspace")
    client = Language([server, *argv[1:]])
    signal.signal(signal.SIGALRM, deadline)
    signal.alarm(22)
    try:
        client.request("initialize", dict(processId=os.getpid(), rootUri=ROOT.as_uri(), capabilities={
            "textDocument": {"publishDiagnostics": {}, "synchronization": {"didSave": True}},
            "workspace": {"workspaceEdit": {"documentChanges": False}}}))
        client.send(method="initialized", params={})
        client.send(method="textDocument/didOpen", params=dict(textDocument=dict(uri=uri, languageId=lang,
                                                                                  version=1, text=data.decode())))
        params = dict(textDocument=document, position=position)
        if method == "diagnostics":
            while uri not in client.diagnostics:
                client.receive()
            result = client.diagnostics[uri]
        elif method == "workspaceSymbol":
            result = client.request("workspace/symbol", dict(query=req.get("symbol", "")))
        else:
            if method == "references":
                params["context"] = dict(includeDeclaration=True)
            if method == "rename":
                params["newName"] = key(req["symbol"])
            if method == "documentSymbol":
                del params["position"]
            result = client.request("textDocument/" + method, params)
        if method == "rename":
            return rename_plan(req, result or {})
        links = []
        if method in ("definition", "references", "documentSymbol", "workspaceSymbol", "diagnostics"):
            for row in (result if isinstance(result, list) else [result])[:200]:
                if not row:
                    continue
                point = row.get("location", row)
                try:
                    target = location(point.get("uri") or point.get("targetUri") or uri)
                except ValueError:
                    continue
                bounds = point.get("range") or point.get("targetSelectionRange") or row.get("selectionRange")
                if bounds:
                    links.append(dict(path=target, line=bounds["start"]["line"]+1, column=bounds["start"]["character"]+1,
                                      label=row.get("name") or row.get("message") or target))
        if method == "completion":
            items = result.get("items", []) if isinstance(result, dict) else result or []
            result = [dict(label=i["label"], detail=i.get("detail")) for i in items[:100]]
        return dict(server=argv[0], links=links, output=json.dumps(result, ensure_ascii=False, indent=2)[:50000])
    finally:
        signal.alarm(0)
        client.close()


def rename_plan(req, result):
    require(not result.get("documentChanges"), "Only text changes are supported")
    edits = []
    for uri, changes in result.get("changes", {}).items():
        name = location(uri)
        file = rel(name)
        version, data = read_version(file)
        lines = data.decode().splitlines(True)

        def offset(point):
            i = point["line"]
            return sum(map(len, lines[:i])) + len(lines[i].encode("utf-16-le")[:2 * point["character"]].decode("utf-16-le"))

        updated = data.decode()
        for change in sorted(changes, key=lambda item: offset(item["range"]["start"]), reverse=True):
            bounds = change["range"]
            updated = updated[:offset(bounds["start"])] + change["newText"] + updated[offset(bounds["end"]):]
        edits.append((name, version, updated))
    require(edits, "No edits returned")
    token = digest(json.dumps(sorted(edits)).encode())
    if req.get("apply"):
        require(req.get("revision") == token, "Rename preview expired")
        for name, version, updated in edits:
            put(rel(name), updated.encode(), version[1],
                lambda: require(read_version(rel(name))[0] == version, "Rename conflict in " + name))
    return dict(revision=token, paths=[item[0] for item in edits], applied=bool(req.get("apply")))
