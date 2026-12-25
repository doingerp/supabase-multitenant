'use client'

import { useEffect, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

interface Question {
  title: string
  description?: string
  /** What the button does, such as "Delete project". */
  action: string
  danger?: boolean
  /** The person must type exactly this before the button works. */
  typeToConfirm?: string
  /** Ask for a text instead of a yes. */
  input?: { label: string; placeholder?: string }
}

type Pending = Question & { resolve: (answer: string | null) => void }

let show: ((question: Pending) => void) | null = null

/** The text for a question with `input`, '' for a plain yes, or null when the person says no. */
export function ask(question: Question): Promise<string | null> {
  return new Promise((resolve) => (show ? show({ ...question, resolve }) : resolve(null)))
}

/** Ask before doing something, in the panel's own style instead of the browser's popup. */
export async function confirmAction(question: Omit<Question, 'input'>): Promise<boolean> {
  return (await ask(question)) !== null
}

/** Shows the questions. Once, in the root layout. */
export function AskDialog() {
  const [question, setQuestion] = useState<Pending | null>(null)
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const current = useRef<Pending | null>(null)

  useEffect(() => {
    show = (next) => {
      current.current?.resolve(null)
      current.current = next
      setText('')
      setQuestion(next)
      setOpen(true)
    }
    return () => {
      show = null
    }
  }, [])

  function answer(value: string | null) {
    current.current?.resolve(value)
    current.current = null
    setOpen(false)
  }

  if (!question) return null
  const ready = question.typeToConfirm !== undefined ? text.trim() === question.typeToConfirm : !question.input || text.trim() !== ''
  const field = question.typeToConfirm !== undefined || question.input

  return (
    <Dialog open={open} onOpenChange={(next) => !next && answer(null)}>
      <DialogContent className="max-w-md" {...(question.description ? {} : { 'aria-describedby': undefined })}>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            // React also sends the submit of a dialog to the form it was opened from.
            e.stopPropagation()
            if (ready) answer(text.trim())
          }}
        >
          <DialogHeader>
            <DialogTitle className="pr-6 text-base leading-snug">{question.title}</DialogTitle>
            {question.description && <DialogDescription>{question.description}</DialogDescription>}
          </DialogHeader>
          {field && (
            <label className="block text-sm">
              <span className="mb-1.5 block text-muted-foreground">
                {question.typeToConfirm !== undefined ? (
                  <>
                    Type <strong className="break-all font-mono font-semibold text-foreground">{question.typeToConfirm}</strong> to confirm
                  </>
                ) : (
                  question.input?.label
                )}
              </span>
              <input
                autoFocus
                autoComplete="off"
                spellCheck={false}
                value={text}
                placeholder={question.input?.placeholder}
                onChange={(e) => setText(e.target.value)}
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus:border-brand"
              />
            </label>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={() => answer(null)}>
              Cancel
            </Button>
            <Button type="submit" variant={question.danger ? 'destructive' : 'default'} size="sm" disabled={!ready}>
              {question.action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
