const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { fileURLToPath, pathToFileURL } = require('node:url')

const extension = fs.readFileSync(path.join(__dirname, '../../src/extension.js'), 'utf8')
const uri = file => ({ scheme: 'file', fsPath: file, toString: () => pathToFileURL(file).href })
const tick = () => new Promise(resolve => setImmediate(resolve))

test('shared linked library, toolchain switch, and multiple outside documents', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'silk-ownership-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const install = version => {
    const prefix = path.join(root, version)
    const compiler = path.join(prefix, process.platform === 'win32' ? 'bin/silkc.exe' : 'bin/silkc')
    const library = path.join(root, version + '-stdlib')
    fs.mkdirSync(path.dirname(compiler), { recursive: true })
    fs.writeFileSync(compiler, '')
    fs.mkdirSync(path.join(prefix, 'lib/silk'), { recursive: true })
    fs.mkdirSync(library)
    fs.symlinkSync(library, path.join(prefix, 'lib/silk/stdlib'), 'junction')
    return { path: compiler, version, library, installed: true }
  }
  const first = install('one')
  const second = install('two')
  const folders = ['left', 'right'].map(name => ({ name, uri: uri(path.join(root, name)) }))
  const tools = new Map(folders.map(f => [f.uri.fsPath, first]))
  const clients = []
  let open, restart
  const workspace = {
    textDocuments: [],
    getConfiguration: () => ({ get: () => 'silk' }),
    getWorkspaceFolder: u => folders.find(f => u.fsPath === f.uri.fsPath || u.fsPath.startsWith(f.uri.fsPath + path.sep)),
    createFileSystemWatcher: () => ({ onDidChange() {}, onDidCreate() {}, onDidDelete() {} }),
    onDidOpenTextDocument: fn => { open = fn },
    onDidChangeConfiguration() {},
    onDidChangeWorkspaceFolders() {},
  }
  class LanguageClient {
    constructor(_id, _name, server, options) {
      this.folder = options.workspaceFolder
      this.patterns = Array.from(options.documentSelector, s => s.pattern)
      const library = tools.get(server.run.options.cwd)?.library
      this.initializeResult = { capabilities: { experimental: { standardLibrary: library && pathToFileURL(library).href } } }
      clients.push(this)
    }
    async start() {}
    async dispose() { this.disposed = true }
  }
  const context = {
    exports: {}, process, console, setTimeout, clearTimeout,
    require: name => {
      if (name === 'vscode') return {
        workspace, Uri: { parse: s => uri(fileURLToPath(s)) },
        commands: { registerCommand: (_, fn) => { restart = fn } },
        window: { showErrorMessage: assert.fail },
      }
      if (name === 'vscode-languageclient/node') return { LanguageClient }
      if (name === 'node:child_process') return {
        execFile: (_, args, options, cb) => setImmediate(() => cb(null, JSON.stringify(tools.get(options.cwd) ?? first), '')),
      }
      return require(name)
    },
  }
  vm.runInNewContext(extension, context)
  context.exports.activate({ subscriptions: [] })
  const show = file => {
    const doc = { languageId: 'silk', uri: uri(file) }
    workspace.textDocuments.push(doc)
    open(doc)
  }
  folders.forEach(f => show(path.join(f.uri.fsPath, 'main.silk')))
  await tick(); await tick(); await tick()
  const active = () => clients.filter(c => !c.disposed)
  const owners = lib => active().filter(c => c.patterns.includes(lib.split(path.sep).join('/') + '/**/*'))
  assert.equal(clients.length, 2)
  assert.equal(owners(first.library).length, 1)
  show(path.join(first.library, 'core.silk'))
  const external = ['a.silk', 'b.silk'].map(name => path.join(root, name))
  external.forEach(show)
  await tick(); await tick(); await tick()
  assert.deepEqual(active().filter(c => !c.folder).map(c => c.patterns), [external.map(file => file.split(path.sep).join('/'))])
  tools.set(folders[0].uri.fsPath, second)
  await restart()
  assert.equal(owners(first.library).length, 1)
  assert.equal(owners(second.library).length, 1)
  assert.deepEqual(active().filter(c => !c.folder).map(c => c.patterns), [external.map(file => file.split(path.sep).join('/'))])
  tools.set(folders[1].uri.fsPath, second)
  await restart()
  assert.equal(owners(first.library).length, 0)
  assert.equal(owners(second.library).length, 1)
  const looseFiles = [path.join(first.library, 'core.silk'), ...external]
  assert.deepEqual(active().filter(c => !c.folder).map(c => c.patterns),
    [looseFiles.map(file => file.split(path.sep).join('/'))])
})
