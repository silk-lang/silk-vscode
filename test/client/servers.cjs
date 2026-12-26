const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const { fileURLToPath, pathToFileURL } = require('node:url')

const source = (name) => fs.readFileSync(path.join(__dirname, '../../src', name), 'utf8')
const uri = (file) => ({ scheme: 'file', fsPath: file, toString: () => pathToFileURL(file).href })
const settle = async () => {
  for (let turn = 0; turn < 10; turn += 1) await new Promise((resolve) => setImmediate(resolve))
}

// Runs the extension against a fake editor with folders `left` and `right`.
const editor = (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'silk-servers-')))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const folders = ['left', 'right'].map((name) => ({ name, uri: uri(path.join(root, name)) }))
  const state = { root, folders, setting: 'silk', clients: [], errors: [], ran: [], serverless: new Set() }
  const listeners = {}
  const commands = {}
  const on = (name) => (listener) => { listeners[name] = listener }
  const workspace = {
    textDocuments: [],
    getConfiguration: () => ({ get: () => state.setting }),
    getWorkspaceFolder: (u) => folders.find((folder) => u.fsPath.startsWith(folder.uri.fsPath + path.sep) || u.fsPath === folder.uri.fsPath),
    createFileSystemWatcher: () => ({ dispose() {} }),
    onDidOpenTextDocument: on('open'),
    onDidChangeConfiguration: on('configuration'),
    onDidChangeWorkspaceFolders: on('folders'),
  }
  class LanguageClient {
    constructor(_id, _name, server, options) {
      this.command = server.run.command
      this.folder = options.workspaceFolder
      this.patterns = Array.from(options.documentSelector, (filter) => filter.pattern)
      state.clients.push(this)
    }
    async start() { this.initializeResult = { capabilities: { experimental: { silkModules: true } } } }
    async sendRequest(method, params) {
      if (method === 'silk/exports') return [{ name: 'read', kind: 12, detail: 'fn read()', uri: params.uri, range: { start: { line: 4, character: 7 }, end: { line: 4, character: 11 } } }]
      return ['std.os.fs', 'std.fs.basic', 'std.fs'].map((name) => ({ name, documentation: `About ${name}.\nMore.`, uri: `file:///${name}` }))
    }
    async dispose() { this.disposed = true }
  }
  const vscode = {
    workspace,
    Uri: { parse: (text) => uri(fileURLToPath(text)) },
    Position: class { constructor(line, character) { Object.assign(this, { line, character }) } },
    RelativePattern: class {},
    Range: class { constructor(...at) { this.at = at } },
    EventEmitter: class { fire() {} },
    TreeItem: class { constructor(label, state) { Object.assign(this, { label, state }) } },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1 },
    ThemeIcon: class {},
    MarkdownString: class { appendCodeblock() {} appendMarkdown() {} },
    commands: {
      registerCommand: (name, run) => { commands[name] = run },
      executeCommand: async (...call) => { state.ran.push(call); return ['a location'] },
    },
    window: { registerTreeDataProvider: (_id, provider) => { state.tree = provider }, showErrorMessage: async (message) => { state.errors.push(message) } },
  }
  const load = (name) => {
    const context = { exports: {}, console, ...globals }
    vm.runInNewContext(source(name), context)
    return context.exports
  }
  const globals = {
    process: { env: { PATH: path.join(root, 'path'), SILK_HOME: path.join(root, 'home') }, cwd: () => root },
    require: (name) => {
      if (name === 'vscode') return vscode
      if (name === 'vscode-languageclient/node') return { LanguageClient }
      if (name === 'node:child_process') return {
        execFile: (file, _args, _options, done) => setImmediate(() => done(state.serverless.has(file) ? new Error('exit 1') : null)),
      }
      if (name === './library') return load('library.js')
      return require(name)
    },
  }
  load('extension.js').activate({ subscriptions: [] })

  // Installs a compiler the way the installer does: `bin/silk` links into a version directory.
  state.install = (home, version = 'one') => {
    const prefix = path.join(root, home, 'versions', version)
    const link = path.join(root, home, 'bin', 'silk')
    fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true })
    fs.mkdirSync(path.join(prefix, 'lib/silk/stdlib'), { recursive: true })
    fs.writeFileSync(path.join(prefix, 'bin/silk'), '', { mode: 0o755 })
    fs.mkdirSync(path.dirname(link), { recursive: true })
    fs.rmSync(link, { force: true })
    fs.symlinkSync(path.join(prefix, 'bin/silk'), link)
    return { compiler: link, library: path.join(prefix, 'lib/silk/stdlib') }
  }
  state.show = async (...files) => {
    for (const file of files) {
      const document = { languageId: 'silk', uri: uri(file) }
      workspace.textDocuments.push(document)
      listeners.open(document)
    }
    await settle()
  }
  state.run = async (name, ...args) => { await commands[name](...args); await settle() }
  state.running = () => state.clients.filter((client) => !client.disposed)
  state.owners = (library) => state.running().filter((client) => client.patterns.includes(library + '/**/*'))
  state.loose = () => state.running().filter((client) => !client.folder).map((client) => client.patterns)
  return state
}

test('each file has one server', async (t) => {
  const e = editor(t)
  const first = e.install('home')
  await e.show(...e.folders.map((folder) => path.join(folder.uri.fsPath, 'main.silk')))
  assert.equal(e.running().length, 2)
  assert.equal(e.owners(first.library).length, 1)

  const core = path.join(first.library, 'core.silk')
  const loose = ['a.silk', 'b.silk'].map((name) => path.join(e.root, name))
  await e.show(core, ...loose)
  assert.deepEqual(e.loose(), [loose])

  // After an update, the files of the old library are ordinary files.
  const second = e.install('home', 'two')
  await e.run('silk.restartServer')
  assert.equal(e.owners(first.library).length, 0)
  assert.equal(e.owners(second.library).length, 1)
  assert.deepEqual(e.loose(), [[core, ...loose]])
  assert.deepEqual(e.errors, [])
})

test('the compiler comes from silk.path, PATH, or the install directory', async (t) => {
  const e = editor(t)
  const [folder] = e.folders
  const used = () => e.running().map((client) => client.command)
  await e.show(path.join(folder.uri.fsPath, 'main.silk'))
  assert.match(e.errors.pop(), /Cannot find the Silk compiler/)

  const installed = e.install('home')
  await e.run('silk.restartServer')
  assert.deepEqual(used(), [installed.compiler])

  fs.mkdirSync(path.join(e.root, 'path'))
  const onPath = path.join(e.root, 'path/silk')
  fs.copyFileSync(installed.compiler, onPath)
  await e.run('silk.restartServer')
  assert.deepEqual(used(), [onPath])

  const built = path.join(folder.uri.fsPath, 'build/silk')
  fs.mkdirSync(path.dirname(built), { recursive: true })
  fs.copyFileSync(installed.compiler, built)
  e.setting = 'build/silk'
  await e.run('silk.restartServer')
  assert.deepEqual(used(), [built])

  e.serverless.add(built)
  await e.run('silk.restartServer')
  assert.deepEqual(used(), [])
  assert.match(e.errors.pop(), /no working language server/)
})

test('a reference count opens its references', async (t) => {
  const e = editor(t)
  const file = path.join(e.root, 'left/main.silk')
  await e.run('silk.showReferences', pathToFileURL(file).href, { line: 3, character: 7 })
  const [command, target, at, locations] = e.ran.at(-1)
  assert.equal(command, 'editor.action.showReferences')
  assert.equal(target.fsPath, file)
  assert.deepEqual({ ...at }, { line: 3, character: 7 })
  assert.deepEqual(locations, ['a location'])
})

test('the standard library is a tree of modules and names', async (t) => {
  const e = editor(t)
  e.install('home')
  assert.equal((await e.tree.getChildren()).length, 0)
  await e.show(path.join(e.root, 'left/main.silk'))
  const labels = (list) => Array.from(list, (entry) => e.tree.getTreeItem(entry).label)

  // `std.os` is only a directory, so it opens no file.
  const roots = await e.tree.getChildren()
  assert.deepEqual(labels(roots), ['fs', 'os'])
  assert.equal(e.tree.getTreeItem(roots[1]).command, undefined)
  assert.deepEqual(labels(await e.tree.getChildren(roots[1])), ['fs'])

  const inside = await e.tree.getChildren(roots[0])
  assert.deepEqual(labels(inside), ['basic', 'read'])
  assert.equal(e.tree.getTreeItem(roots[0]).description, 'About std.fs.')
  const [, { selection }] = e.tree.getTreeItem(inside[1]).command.arguments
  assert.deepEqual(Array.from(selection.at), [4, 7, 4, 11])
})
