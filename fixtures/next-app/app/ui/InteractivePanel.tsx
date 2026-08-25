'use client'

import { useState } from 'react'
import styles from './InteractivePanel.module.css'

export function InteractivePanel() {
  const [count, setCount] = useState(0)
  return (
    <article className={styles.panel}>
      <p>Client component</p>
      <strong>{count}</strong>
      <button onClick={() => setCount(value => value + 1)}>Increment</button>
      <img src="/missing-fixture-image.png" alt="" />
    </article>
  )
}
