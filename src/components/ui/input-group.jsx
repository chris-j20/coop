import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"

function InputGroup({ className, ...props }) {
  return <div role="group" data-slot="input-group" className={cn("flex w-full items-end gap-1.5 rounded-2xl border border-transparent bg-muted p-1.5 focus-within:border-ring", className)} {...props} />
}

function InputGroupTextarea({ className, ...props }) {
  return <Textarea data-slot="input-group-control" className={cn("min-h-7 min-w-0 flex-1 resize-none rounded-none border-0 bg-transparent px-2.5 py-0.5 leading-6 shadow-none focus-visible:ring-0 dark:bg-transparent", className)} {...props} />
}

function InputGroupButton({ className, ...props }) {
  return <Button size="icon-sm" className={cn("size-7 rounded-full", className)} {...props} />
}

export { InputGroup, InputGroupButton, InputGroupTextarea }
