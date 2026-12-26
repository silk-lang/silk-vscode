// The standard library as a tree: modules, the modules inside them, and what each one offers.
// The language server answers `silk/modules` and `silk/exports`, so the tree always shows the
// library that the code is checked against.
const vscode = require('vscode')

// Protocol symbol kinds count from one, the editor's from zero.
const ICONS = {
  2: 'symbol-module', 5: 'symbol-class', 10: 'symbol-enum', 11: 'symbol-interface',
  12: 'symbol-method', 13: 'symbol-variable', 14: 'symbol-constant', 23: 'symbol-structure',
}

const lastPart = (name) => name.slice(name.lastIndexOf('.') + 1)

// Nests `std.collections.vec` under `std.collections`. A parent that is only a directory has no uri.
const nest = (modules) => {
  const nodes = new Map()
  const roots = []
  const node = (name) => {
    let found = nodes.get(name)
    if (!found) {
      found = { name, modules: [] }
      nodes.set(name, found)
      const parent = name.slice(0, name.lastIndexOf('.'))
      ;(parent.includes('.') ? node(parent).modules : roots).push(found)
    }
    return found
  }
  for (const module of modules) Object.assign(node(module.name), module)
  const sort = (list) => {
    list.sort((a, b) => a.name.localeCompare(b.name))
    list.forEach((child) => sort(child.modules))
    return list
  }
  return sort(roots)
}

const open = (uri, range) => {
  const start = range?.start ?? { line: 0, character: 0 }
  const end = range?.end ?? start
  return {
    command: 'vscode.open',
    title: 'Open',
    arguments: [
      vscode.Uri.parse(uri),
      {
        preview: true,
        selection: new vscode.Range(start.line, start.character, end.line, end.character),
      },
    ],
  }
}

// `client` returns a running language client whose server knows these requests, or undefined.
exports.createLibrary = (client) => {
  const changed = new vscode.EventEmitter()

  const getChildren = async (parent) => {
    const server = client()
    if (!server) return []
    if (!parent) return nest(await server.sendRequest('silk/modules', {}))
    const names = parent.uri ? await server.sendRequest('silk/exports', { uri: parent.uri }) : []
    return [...parent.modules, ...names]
  }

  const getTreeItem = (entry) => {
    const { Collapsed, None } = vscode.TreeItemCollapsibleState
    const item = new vscode.TreeItem(lastPart(entry.name), entry.modules ? Collapsed : None)
    const tooltip = new vscode.MarkdownString()
    if (entry.modules) {
      item.iconPath = new vscode.ThemeIcon('symbol-module')
      item.description = entry.documentation?.split('\n')[0]
      tooltip.appendCodeblock(`import ${entry.name}`, 'silk')
    } else {
      item.iconPath = new vscode.ThemeIcon(ICONS[entry.kind] ?? 'symbol-misc')
      item.description = entry.detail
      tooltip.appendCodeblock(entry.detail ?? entry.name, 'silk')
    }
    if (entry.documentation) tooltip.appendMarkdown(entry.documentation)
    item.tooltip = tooltip
    if (entry.uri) item.command = open(entry.uri, entry.range)
    return item
  }

  return {
    provider: { onDidChangeTreeData: changed.event, getChildren, getTreeItem },
    refresh: () => {
      void vscode.commands.executeCommand('setContext', 'silk.hasLibrary', Boolean(client()))
      changed.fire()
    },
  }
}
