import { useId, useState, type FormEvent } from 'react'
import { typedCode } from '../../../shared/auth'
import { Button, Field, TextInput } from '../../design-system'
import styles from './account.module.css'
import { problemWith } from './useAccount'

type CodeFormProps = {
  /** The button's word, such as Continue. */
  button: string
  /** Fills the width, as the login panel's buttons do. */
  full?: boolean
  /** Whether the box takes the focus as it appears: yes, unless the panel shows it without being asked. */
  focused?: boolean
  /** Sends the code to the API. What it refuses is shown under the box, which is emptied for the next one. */
  onCode: (code: string) => Promise<void>
}

/** The six digits from an authenticator app: at sign-in, on an email link's page and in the Account panel.
    Placeholder wording until Justin's. */
export function CodeForm({ button, full = false, focused = true, onCode }: CodeFormProps) {
  const id = useId()
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const typed = typedCode.safeParse(code)

  const send = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !typed.success) return
    setBusy(true)
    setError('')
    try {
      await onCode(typed.data)
    } catch (problem) {
      setCode('')
      setError(problemWith(problem))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={send}>
      <Field label="Code" htmlFor={`${id}-code`} note="The six digits your authenticator app shows for Borrowed Instruction.">
        <TextInput
          id={`${id}-code`}
          inputMode="numeric"
          autoComplete="one-time-code"
          autoFocus={focused}
          locked={busy}
          value={code}
          placeholder="123 456"
          onChange={(e) => {
            setCode(e.target.value)
            setError('')
          }}
        />
      </Field>
      <Button full={full} size={full ? undefined : 'sm'} type="submit" disabled={busy || !typed.success}>
        {button}
      </Button>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </form>
  )
}
