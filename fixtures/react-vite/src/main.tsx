import React from 'react'
import ReactDOM from 'react-dom/client'
import { ProductCard } from './ProductCard'
import './styles.css'

function App() {
  return (
    <main>
      <header className="hero">
        <p className="eyebrow">React + Vite fixture</p>
        <h1>Choose a plan that grows with you.</h1>
        <p>Nested components, CSS variables, responsive layout, and a deliberate accessibility issue exercise Design Mode evidence.</p>
      </header>
      <section className="grid" aria-label="Plans">
        <ProductCard name="Starter" price="$0" featured={false} />
        <ProductCard name="Studio" price="$24" featured />
      </section>
    </main>
  )
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><App /></React.StrictMode>,
)
