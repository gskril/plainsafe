// The trash icon button on a row of a settings list.
import { Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'

export function DeleteButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="icon" aria-label={label} onClick={onClick}>
      <Trash2 />
    </Button>
  )
}
