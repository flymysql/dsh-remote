"""Point-in-time counters only. No files, processes or monitoring agents are left behind."""


def counters():
    disk = shutil.disk_usage(ROOT)
    sample = dict(at=time.time(), disk=disk.used, capacity=disk.total,
                  platform=sys.platform, gpu=[])

    def read(path):
        return Path(path).read_text()

    def percent(used, total):
        return round(max(0, min(100, 100 * used / total)), 2)

    if sys.platform == "darwin":
        import ctypes as c
        lib = c.CDLL("/usr/lib/libSystem.B.dylib")
        ticks = (c.c_uint * 4)()
        size = c.c_uint(4)
        if lib.host_statistics(lib.mach_host_self(), 3, ticks, c.byref(size)) == 0:
            sample.update(total=sum(ticks), idle=ticks[2])
        total = int(run(["/usr/sbin/sysctl", "-n", "hw.memsize"]))
        vm = run(["/usr/bin/vm_stat"]).decode()
        page = int(re.search(r"page size of (\d+)", vm)[1])
        free = sum(int(n) for n in re.findall(r"Pages (?:free|inactive|speculative):\s+(\d+)", vm))
        sample.update(memory=percent(total - free * page, total), ram=total)
        net = run(["/usr/sbin/netstat", "-ibn"]).decode().splitlines()
        rows = [line.split() for line in net if "<Link#" in line and not line.startswith("lo")]
        sample.update(rx=sum(int(r[-5]) for r in rows if r[-5].isdigit()),
                      tx=sum(int(r[-2]) for r in rows if r[-2].isdigit()))
    elif sys.platform.startswith("linux"):
        cpu = list(map(int, read("/proc/stat").splitlines()[0].split()[1:9]))
        sample.update(total=sum(cpu), idle=cpu[3] + cpu[4])
        mem = {k: int(v) * 1024 for k, v in re.findall(r"^(\w+):\s+(\d+)", read("/proc/meminfo"), re.M)}
        total = mem["MemTotal"]
        sample.update(memory=percent(total - mem.get("MemAvailable", mem["MemFree"]), total), ram=total)
        rows = [line.split(":", 1)[1].split() for line in read("/proc/net/dev").splitlines()
                if ":" in line and line.split(":", 1)[0].strip() != "lo"]
        sample.update(rx=sum(int(r[0]) for r in rows), tx=sum(int(r[8]) for r in rows))
        for path in ("/usr/bin/nvidia-smi", "/usr/local/nvidia/bin/nvidia-smi"):
            if not os.access(path, os.X_OK):
                continue
            try:
                lines = run([path, "--query-gpu=index,utilization.gpu,memory.used,memory.total",
                             "--format=csv,noheader,nounits"], timeout=2).decode().splitlines()
                for line in lines[:32]:
                    fields = [x.strip() for x in line.split(",")]
                    if len(fields) == 4 and all(x.isdigit() for x in fields):
                        index, busy, used, capacity = map(int, fields)
                        sample["gpu"].append(dict(index=index, busy=busy, used=used, capacity=capacity))
            except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
                pass
            break
    return dict(sample=sample)
