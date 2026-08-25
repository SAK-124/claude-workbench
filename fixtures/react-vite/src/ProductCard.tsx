import styles from './ProductCard.module.css'

export function ProductCard({ name, price, featured }: { name: string; price: string; featured: boolean }) {
  return (
    <article className={`${styles.card} ${featured ? styles.featured : ''}`}>
      <span>{featured ? 'Most popular' : 'For personal projects'}</span>
      <h2>{name}</h2>
      <strong>{price}</strong>
      <button onClick={() => console.info(`Selected ${name}`)}>Select plan</button>
      <div className={styles.fakeButton} onClick={() => console.warn('Keyboard-inaccessible fixture control')}>Compare details</div>
    </article>
  )
}
