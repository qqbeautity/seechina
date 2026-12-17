import { lazy, Suspense, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, Routes, Route } from 'react-router-dom'
import { application } from './application.js'
import { sample } from './sample.js'
import './style.css'

const Admin = lazy(() => import('./admin.js'))
function Apply(){
  const [result,setResult] = useState('')
  return <><button className="rounded bg-blue-800 p-3 text-white" onClick={() =>
    setResult(application.safeParse(sample).success?'校验通过，未提交':'校验失败')
  }>校验虚构申请</button><p role="status">{result}</p></>
}
const TestApply=lazy(()=>import('./TestApply.js'))
const Console=lazy(()=>import('./admin/App.js'))
createRoot(document.getElementById('root')!).render(import.meta.env.MODE==='integration'?<Suspense fallback="Loading…"><TestApply/></Suspense>:import.meta.env.MODE==='admin'?<Suspense fallback="加载中"><Console/></Suspense>:<BrowserRouter>
  <main className="mx-auto max-w-xl space-y-6 p-8">
    <h1 className="text-2xl font-bold">SeeChina · 演示，不保存报名</h1>
    <nav className="flex gap-6 text-blue-800 underline">
      <Link to="/">首页</Link><Link to="/apply">报名校验</Link>
      <Link to="/admin/applications">虚构报名</Link>
    </nav>
    <Suspense fallback="加载中"><Routes>
      <Route path="/" element={<p>本地联调 · 无云端连接</p>}/>
      <Route path="/apply" element={<Apply/>}/>
      <Route path="/admin/applications" element={<Admin/>}/>
    </Routes></Suspense>
  </main>
</BrowserRouter>)
