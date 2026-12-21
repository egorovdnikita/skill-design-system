// Формирует текст для Figma. Никаких сетевых вызовов и исполнения входного JSON.
import {readFileSync} from 'node:fs'
const key=process.argv[2]
if(!['inventory','recovery','foundations','components','bindings','migration','documentation','quality','contrast','verification'].includes(key))
  throw Error('Укажите поддерживаемый сценарий')
const input=JSON.parse(readFileSync(0,'utf8'))
if (!input||typeof input!=='object'||Array.isArray(input)) throw Error('Ожидается объект')
const body=readFileSync(new URL('./'+key+'.js',import.meta.url),'utf8')
const result='if (figma.skipInvisibleInstanceChildren) figma.skipInvisibleInstanceChildren = false\nconst input = JSON.parse('+JSON.stringify(JSON.stringify(input))+')\n'+body
if(Buffer.byteLength(JSON.stringify({code:result}))>95000)throw Error('Уменьшите размер пакета')
process.stdout.write(result+'\n')
