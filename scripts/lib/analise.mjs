// Leitura do código que as ferramentas de gate não cobrem. Usa o parser do TypeScript, sem executar nada.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { builtinModules } from 'node:module'
import path from 'node:path'
import ts from 'typescript'

const CODIGO = /\.[cm]?[jt]sx?$/
const FORA = new Set(['node_modules', 'dist'])

// Chamadas só pelos scripts deste harness, sem import nem script no package.json.
const FERRAMENTAS = {
  api: ['prisma', 'tsx', 'typescript', 'vitest'],
  web: ['typescript', 'vite'],
}

export function arquivosDe(dir, filtro = CODIGO) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    const p = path.join(dir, item.name)
    if (item.isDirectory()) return FORA.has(item.name) ? [] : arquivosDe(p, filtro)
    return filtro.test(item.name) ? [p] : []
  })
}

const importsDe = (arquivo) =>
  ts.preProcessFile(readFileSync(arquivo, 'utf8'), true, true).importedFiles.map((i) => i.fileName)

const pacoteDe = (especificador) =>
  especificador.startsWith('@') ? especificador.split('/').slice(0, 2).join('/') : especificador.split('/')[0]

// O Knip não acusa dependência que também é peer opcional de outra (ex.: sass e terser, por causa do vite).
export function dependenciasSemUso(pasta) {
  const usados = new Set(FERRAMENTAS[pasta])
  for (const arquivo of arquivosDe(pasta)) {
    for (const nome of importsDe(arquivo)) {
      if (nome.startsWith('.')) continue
      if (builtinModules.includes(nome.replace(/^node:/, ''))) usados.add('@types/node')
      const pacote = pacoteDe(nome)
      usados.add(pacote)
      usados.add(`@types/${pacote.replace(/^@/, '').replace('/', '__')}`)
    }
  }
  const pkg = JSON.parse(readFileSync(path.join(pasta, 'package.json'), 'utf8'))
  const declarados = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
  return declarados.flatMap((campo) => Object.keys(pkg[campo] ?? {})).filter((nome) => !usados.has(nome))
}

// O Knip ignora .d.ts. Um .d.ts que exporta é módulo: se ninguém importa, está sem uso.
export function declaracoesSemUso(pasta) {
  const importados = new Set()
  for (const arquivo of arquivosDe(pasta)) {
    for (const nome of importsDe(arquivo).filter((n) => n.startsWith('.'))) {
      importados.add(path.join(path.dirname(arquivo), nome).replace(/(\.d)?\.[cm]?[jt]s$/, ''))
    }
  }
  return arquivosDe(pasta, /\.d\.[cm]?ts$/).filter((arquivo) => {
    const fonte = ts.createSourceFile(arquivo, readFileSync(arquivo, 'utf8'), ts.ScriptTarget.Latest)
    return ts.isExternalModule(fonte) && !importados.has(arquivo.replace(/\.d\.[cm]?ts$/, ''))
  })
}

// Folha de estilo, imagem ou JSON dentro de src/ que nenhum arquivo cita. O Knip só olha código.
export function outrosArquivosSemUso(pasta) {
  const src = path.join(pasta, 'src')
  const citados = new Set()
  for (const arquivo of arquivosDe(pasta, /\.([cm]?[jt]sx?|css|html)$/)) {
    for (const [, , texto] of readFileSync(arquivo, 'utf8').matchAll(/(["'`(])([^"'`()\n]+\.\w+)(?:\?[\w&=]*)?(?=["'`)])/g)) {
      citados.add(texto.startsWith('/') ? path.join(pasta, texto) : path.join(path.dirname(arquivo), texto))
    }
  }
  return arquivosDe(src, /./).filter((arquivo) => !CODIGO.test(arquivo) && !citados.has(arquivo))
}

// Qualquer texto em web/ que aponte para um caminho dentro de api/ (glob do Vite, new URL, ?raw).
export function caminhosParaApi() {
  const api = path.resolve('api') + path.sep
  const achados = []
  for (const arquivo of arquivosDe('web')) {
    const fonte = ts.createSourceFile(arquivo, readFileSync(arquivo, 'utf8'), ts.ScriptTarget.Latest, true)
    const visitar = (node) => {
      if (ts.isStringLiteralLike(node) && /^!?\.\.?\//.test(node.text)) {
        const alvo = path.resolve(path.dirname(arquivo), node.text.replace(/^!/, '').split('?')[0])
        if ((alvo + path.sep).startsWith(api)) {
          achados.push({ arquivo, linha: fonte.getLineAndCharacterOfPosition(node.getStart()).line + 1, alvo: node.text })
        }
      }
      ts.forEachChild(node, visitar)
    }
    visitar(fonte)
  }
  return achados
}
