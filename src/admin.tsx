import { sample } from './sample.js'
export default function Admin(){
  return <p>固定样例：{sample.name} · {sample.email.replace(/^.+@/,'***@')}</p>
}
