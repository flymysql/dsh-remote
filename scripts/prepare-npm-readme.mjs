// npm treats package.json.readme as BODY TEXT, and otherwise may select a
// localized README redirect. Run on the publish staging tree before packing.
import {readFileSync,writeFileSync} from 'node:fs'
import path from 'node:path'
import {pathToFileURL} from 'node:url'

export function prepareNpmReadme(directory) {
  const file=path.join(directory,'package.json')
  const manifest=JSON.parse(readFileSync(file,'utf8'))
  const readme=readFileSync(path.join(directory,'README.md'),'utf8')
  if(readme.length<1000)throw Error('Refusing to publish a missing or redirect-only README')
  // Keep the gallery branch-relative on GitHub, but make both thumbnails
  // and full-size links independent of the package page on npm.
  manifest.readme=readme.replace(/\]\((docs\/shots\/[\w.-]+\.png)\)/g,
    '](https://raw.githubusercontent.com/flymysql/dsh-remote/main/$1)')
  manifest.readmeFilename='README.md'
  writeFileSync(file,JSON.stringify(manifest,null,2)+'\n')
  return {filename:manifest.readmeFilename,characters:manifest.readme.length}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  console.log('npm README:',JSON.stringify(prepareNpmReadme(path.resolve(process.argv[2]||'.'))))
}
