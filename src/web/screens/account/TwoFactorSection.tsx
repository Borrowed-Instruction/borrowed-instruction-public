import { useId, useState, type FormEvent } from 'react'
import type { Account, TwoFactorSetup } from '../../../shared/account'
import { accountApi } from '../../api'
import { contactAddresses } from '../../contact'
import { Button, Field, LinkButton, QrCode, TextInput } from '../../design-system'
import styles from './account.module.css'
import { CodeForm } from './CodeForm'
import { problemWith } from './useAccount'

type TwoFactorSectionProps = {
  account: Account
  onChanged: (account: Account) => void
}

type Step =
  | { kind: 'resting' }
  /** Turning it on: the current password first. */
  | { kind: 'password' }
  /** The key and its QR code, shown once, waiting for a first code. */
  | { kind: 'setup'; setup: TwoFactorSetup }
  /** Turning it off: a code first. */
  | { kind: 'turningOff' }

/** The key in groups of four, as authenticator apps show it. */
const grouped = (key: string) => key.match(/.{1,4}/g)?.join(' ') ?? key

/** Two-factor sign-in in the Account panel, for anyone who wants it (pull request 28). A moderator or founder must
    have it, so theirs can't be turned off, and they're asked for a new code once their last is too old for their
    role. Not designed by Justin yet: built from the panel's own pieces, with placeholder wording. */
export function TwoFactorSection({ account, onChanged }: TwoFactorSectionProps) {
  const id = useId()
  const [step, setStep] = useState<Step>({ kind: 'resting' })
  const [password, setPassword] = useState('')
  const [note, setNote] = useState<{ text: string; problem: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const hasRole = account.role !== 'curator'

  const go = (next: Step) => {
    setStep(next)
    setPassword('')
    setNote(null)
  }

  const start = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || password === '') return
    setBusy(true)
    try {
      go({ kind: 'setup', setup: await accountApi.startTwoFactor(password) })
    } catch (problem) {
      setNote({ text: problemWith(problem), problem: true })
    } finally {
      setBusy(false)
    }
  }

  const turnOn = async (code: string) => {
    await accountApi.turnOnTwoFactor(code)
    go({ kind: 'resting' })
    onChanged({ ...account, twoFactor: true })
    setNote({ text: 'Anywhere else you were signed in has been signed out.', problem: false })
  }

  const turnOff = async (code: string) => {
    await accountApi.turnOffTwoFactor(code)
    go({ kind: 'resting' })
    onChanged({ ...account, twoFactor: false })
    setNote({ text: 'Signing in asks only for your password now.', problem: false })
  }

  /* A new code makes the role usable again, unless the app was added after the role was given. */
  const refreshRole = async (code: string) => {
    await accountApi.code(code)
    const { handle, role, status, twoFactor, roleReady } = await accountApi.me()
    onChanged({ handle, role, status, twoFactor, roleReady })
    setNote(
      roleReady
        ? null
        : { text: 'Your authenticator app is newer than your role. A founder has to give you the role again.', problem: true },
    )
  }

  const noteLine = note && (
    <p className={note.problem ? styles.error : styles.done} role={note.problem ? 'alert' : 'status'}>
      {note.text}
    </p>
  )

  const roleSection = hasRole && (
    <div className={styles.section}>
      <p className={styles.intro}>
        You're a {account.role}. {account.roleReady ? 'Your code is asked for every 12 hours.' : 'To use your role, give a new code.'}
      </p>
      {account.twoFactor && !account.roleReady && <CodeForm button="Give the code" focused={false} onCode={refreshRole} />}
    </div>
  )

  const twoFactorSection = (
    <div className={styles.section}>
      {step.kind === 'resting' && !account.twoFactor && (
        <>
          <p className={styles.intro}>
            Two-factor sign-in is off. Turn it on, and signing in asks for a code from an app on your phone as well as your
            password.
          </p>
          <Button size="sm" onClick={() => go({ kind: 'password' })}>
            Turn on two-factor sign-in
          </Button>
        </>
      )}

      {step.kind === 'password' && (
        <form onSubmit={start}>
          <Field label="Current password, to turn on two-factor sign-in" htmlFor={`${id}-password`}>
            <TextInput
              id={`${id}-password`}
              type="password"
              autoComplete="current-password"
              autoFocus
              locked={busy}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value)
                setNote(null)
              }}
            />
          </Field>
          <div className={styles.actions}>
            <Button size="sm" type="submit" disabled={busy || password === ''}>
              Continue
            </Button>
            <span className={styles.action}>
              <LinkButton onClick={() => go({ kind: 'resting' })}>Cancel</LinkButton>
            </span>
          </div>
        </form>
      )}

      {step.kind === 'setup' && (
        <>
          <p className={styles.intro}>
            {step.setup.qr === null
              ? 'In an authenticator app on your phone, add an account and type this key. Then type the code it shows.'
              : 'Scan this with an authenticator app on your phone, then type the code it shows. If you can\'t scan it, type the key into the app instead.'}
          </p>
          {step.setup.qr !== null && <QrCode rows={step.setup.qr} label="A QR code for your authenticator app. The key below does the same." />}
          <p className={styles.key}>{grouped(step.setup.key)}</p>
          <CodeForm button="Turn it on" onCode={turnOn} />
          <p className={styles.foot}>
            <LinkButton onClick={() => go({ kind: 'resting' })}>Cancel</LinkButton>
          </p>
        </>
      )}

      {step.kind === 'resting' && account.twoFactor && (
        <>
          <p className={styles.intro}>
            Two-factor sign-in is on.{hasRole ? ' Your role needs it, so it stays on.' : ''} If you lose your phone, write to{' '}
            {contactAddresses.hello}.
          </p>
          {!hasRole && (
            <Button variant="secondary" size="sm" onClick={() => go({ kind: 'turningOff' })}>
              Turn it off
            </Button>
          )}
        </>
      )}

      {step.kind === 'turningOff' && (
        <>
          <p className={styles.intro}>To turn off two-factor sign-in, give a code from your authenticator app.</p>
          <CodeForm button="Turn it off" onCode={turnOff} />
          <p className={styles.foot}>
            <LinkButton onClick={() => go({ kind: 'resting' })}>Keep it on</LinkButton>
          </p>
        </>
      )}
      {noteLine}
    </div>
  )

  return (
    <>
      {roleSection}
      {twoFactorSection}
    </>
  )
}
