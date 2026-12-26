import { useId, useState, type FormEvent } from 'react'
import { typedHandle, type Account } from '../../../shared/account'
import { accountApi } from '../../api'
import { Button, Field, LinkButton, SidePanel, TextInput } from '../../design-system'
import styles from './account.module.css'
import { problemWith } from './useAccount'
import { passwordProblem } from './passwords'
import { TwoFactorSection } from './TwoFactorSection'

type AccountPanelProps = {
  open: boolean
  onClose: () => void
  account: Account
  /** Called with the account as the API now has it, after the username or two-factor sign-in changes. */
  onChanged: (account: Account) => void
  onSignOut: () => void
}

/** The signed-in person's account: the username (typed, or drawn at random), the password, two-factor sign-in, and
    signing out.
    Changing the email address isn't in the alpha (decided 2026-11-28). Justin hasn't designed this panel yet: it's
    built from the prototype's panel, fields and buttons, with placeholder wording. */
export function AccountPanel({ open, onClose, account, onChanged, onSignOut }: AccountPanelProps) {
  const id = useId()
  const [handle, setHandle] = useState(account.handle)
  const [handleNote, setHandleNote] = useState<{ text: string; problem: boolean } | null>(null)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [passwordNote, setPasswordNote] = useState<{ text: string; problem: boolean } | null>(null)
  const [busy, setBusy] = useState(false)

  /* Opening the panel starts from the account as it is; closing it forgets any passwords typed. */
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    setHandle(account.handle)
    setHandleNote(null)
    setCurrent('')
    setNext('')
    setAgain('')
    setPasswordNote(null)
  }

  const typed = typedHandle.safeParse(handle)
  const handleChanged = typed.success && typed.data !== account.handle

  const saveHandle = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !handleChanged) return
    setBusy(true)
    try {
      const answer = await accountApi.update({ handle })
      if ('handle' in answer) {
        onChanged({ ...account, handle: answer.handle })
        setHandle(answer.handle)
        setHandleNote({ text: 'Saved. Your old name will never be given to anyone else.', problem: false })
      }
    } catch (problem) {
      setHandleNote({ text: problemWith(problem), problem: true })
    } finally {
      setBusy(false)
    }
  }

  const drawHandle = async () => {
    if (busy) return
    setBusy(true)
    try {
      const answer = await accountApi.drawHandle()
      onChanged({ ...account, handle: answer.handle })
      setHandle(answer.handle)
      setHandleNote({ text: 'Drawn and saved. Your old name will never be given to anyone else.', problem: false })
    } catch (problem) {
      setHandleNote({ text: problemWith(problem), problem: true })
    } finally {
      setBusy(false)
    }
  }

  const changePassword = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    const problem = current === '' ? 'Type your current password.' : passwordProblem(next, again)
    if (problem) {
      setPasswordNote({ text: problem, problem: true })
      return
    }
    setBusy(true)
    try {
      await accountApi.update({ password: next, currentPassword: current })
      setCurrent('')
      setNext('')
      setAgain('')
      setPasswordNote({ text: 'Your password is changed. Anywhere else you were signed in has been signed out.', problem: false })
    } catch (failure) {
      setPasswordNote({ text: problemWith(failure), problem: true })
    } finally {
      setBusy(false)
    }
  }

  const handleHint = !typed.success
    ? '3 to 24 letters and digits, starting with a letter.'
    : 'Shown beside what you add and the readings you leave. You can change it three times a day.'

  return (
    <SidePanel title="Account" open={open} onClose={onClose}>
      <form className={styles.section} onSubmit={saveHandle}>
        <Field
          label="Username"
          htmlFor={`${id}-handle`}
          action={
            <span className={styles.action}>
              <LinkButton onClick={drawHandle} disabled={busy}>
                Draw a random one
              </LinkButton>
            </span>
          }
          note={handleNote?.text ?? handleHint}
          problem={handleNote?.problem ?? (handle.trim() !== '' && !typed.success)}
        >
          <TextInput
            id={`${id}-handle`}
            autoComplete="username"
            locked={busy}
            value={handle}
            onChange={(e) => {
              setHandle(e.target.value)
              setHandleNote(null)
            }}
          />
        </Field>
        <Button size="sm" type="submit" disabled={busy || !handleChanged}>
          Save username
        </Button>
      </form>

      <form className={styles.section} onSubmit={changePassword}>
        <Field label="Current password" htmlFor={`${id}-current`}>
          <TextInput
            id={`${id}-current`}
            type="password"
            autoComplete="current-password"
            locked={busy}
            value={current}
            onChange={(e) => {
              setCurrent(e.target.value)
              setPasswordNote(null)
            }}
          />
        </Field>
        <Field label="New password" htmlFor={`${id}-next`} note="At least 12 characters.">
          <TextInput
            id={`${id}-next`}
            type="password"
            autoComplete="new-password"
            locked={busy}
            value={next}
            onChange={(e) => {
              setNext(e.target.value)
              setPasswordNote(null)
            }}
          />
        </Field>
        <Field label="New password again" htmlFor={`${id}-again`}>
          <TextInput
            id={`${id}-again`}
            type="password"
            autoComplete="new-password"
            locked={busy}
            value={again}
            onChange={(e) => {
              setAgain(e.target.value)
              setPasswordNote(null)
            }}
          />
        </Field>
        <Button size="sm" type="submit" disabled={busy || current === '' || next === ''}>
          Change password
        </Button>
        {passwordNote && (
          <p className={passwordNote.problem ? styles.error : styles.done} role={passwordNote.problem ? 'alert' : 'status'}>
            {passwordNote.text}
          </p>
        )}
      </form>

      {/* Closing the panel forgets a setup that wasn't finished, key and all. */}
      {open && <TwoFactorSection account={account} onChanged={onChanged} />}

      <div className={styles.section}>
        <Button variant="secondary" full onClick={onSignOut}>
          Sign out
        </Button>
        <p className={styles.foot}>To change the email address you sign in with, ask Sahor or Justin for now.</p>
      </div>
    </SidePanel>
  )
}
