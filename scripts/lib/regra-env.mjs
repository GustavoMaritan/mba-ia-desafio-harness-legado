// Regra de ESLint da G5: a variável de ambiente só é lida na pasta de config.
// Segue o objeto (process ou import.meta), não o texto "process.env": apelido, desestruturação,
// colchete, cast e import de node:process também contam.

const EMBRULHOS = new Set([
  'TSAsExpression',
  'TSTypeAssertion',
  'TSNonNullExpression',
  'TSSatisfiesExpression',
  'ChainExpression',
])
const MODULO_PROCESS = new Set(['process', 'node:process'])

function sobeEmbrulhos(node) {
  let atual = node
  while (EMBRULHOS.has(atual.parent?.type)) atual = atual.parent
  return atual
}

// Nome fixo de uma propriedade, ou null quando só se conhece em tempo de execução.
function nomeFixo(chave, computada) {
  if (!computada && chave.type === 'Identifier') return chave.name
  if (chave.type === 'Literal') return String(chave.value)
  if (chave.type === 'TemplateLiteral' && chave.expressions.length === 0) return chave.quasis[0].value.cooked
  return null
}

const nomesDoPadrao = (padrao) =>
  padrao.properties.map((p) => (p.type === 'Property' ? nomeFixo(p.key, p.computed) : null))

// O uso do objeto chega (ou pode chegar) em `propriedade`? Membro ou desestruturação de outro nome está liberado.
function alcanca(node, propriedade) {
  const usado = sobeEmbrulhos(node)
  const pai = usado.parent
  if (pai.type === 'MemberExpression' && pai.object === usado) {
    const nome = nomeFixo(pai.property, pai.computed)
    return nome === null || nome === propriedade
  }
  if (pai.type === 'VariableDeclarator' && pai.init === usado && pai.id.type === 'ObjectPattern') {
    return nomesDoPadrao(pai.id).some((nome) => nome === null || nome === propriedade)
  }
  // apelido, argumento, valor padrão: dali em diante ninguém acompanha, então não pode
  return pai.type !== 'UnaryExpression'
}

export const envSoEmConfig = {
  meta: {
    type: 'problem',
    schema: [{ enum: ['process', 'import.meta'] }],
    messages: { fora: '{{objeto}}.env só na pasta de config' },
  },
  create(context) {
    const objeto = context.options[0]
    const acusar = (node) => context.report({ node, messageId: 'fora', data: { objeto } })

    if (objeto === 'import.meta') {
      return {
        MetaProperty(node) {
          if (node.meta.name === 'import' && alcanca(node, 'env')) acusar(node)
        },
      }
    }

    function referenciasGlobais(nome) {
      const escopo = context.sourceCode.scopeManager.globalScope
      const variavel = escopo.set.get(nome)
      const declarada = variavel && variavel.defs.length === 0 ? variavel.references : []
      const solta = escopo.through.filter((r) => r.identifier.name === nome)
      return [...new Set([...declarada, ...solta].map((r) => r.identifier))]
    }
    const origem = (node) => {
      if (node && MODULO_PROCESS.has(node.value)) acusar(node)
    }

    return {
      Program() {
        for (const id of referenciasGlobais('process')) if (alcanca(id, 'env')) acusar(id)
        for (const id of [...referenciasGlobais('globalThis'), ...referenciasGlobais('global')]) {
          if (!alcanca(id, 'process')) continue
          const usado = sobeEmbrulhos(id)
          const membro = usado.parent.type === 'MemberExpression' && usado.parent.object === usado ? usado.parent : null
          if (!membro || nomeFixo(membro.property, membro.computed) === null || alcanca(membro, 'env')) acusar(id)
        }
      },
      ImportDeclaration: (node) => origem(node.source),
      ExportNamedDeclaration: (node) => origem(node.source),
      ExportAllDeclaration: (node) => origem(node.source),
      ImportExpression: (node) => origem(node.source),
      TSExternalModuleReference: (node) => origem(node.expression),
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'require') origem(node.arguments[0])
      },
    }
  },
}
