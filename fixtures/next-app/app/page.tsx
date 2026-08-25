import { cookies } from 'next/headers'
import { InteractivePanel } from './ui/InteractivePanel'
import styles from './page.module.css'

export default async function Home() {
  const cookieStore = await cookies()
  const signedIn = cookieStore.has('fixture-session')
  return (
    <main className={styles.main}>
      <section className={styles.copy}>
        <p>Next.js App Router fixture</p>
        <h1>Server and client components in one selectable surface.</h1>
        <span>{signedIn ? 'Authenticated fixture state' : 'Guest fixture state'}</span>
      </section>
      <InteractivePanel />
    </main>
  )
}
