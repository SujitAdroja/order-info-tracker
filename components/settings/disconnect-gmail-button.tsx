"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { disconnectGmailAction } from "@/app/actions/email-connections";
import { OnlineButton } from "@/components/pwa/online-button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

/** Stops all Gmail access; orders already imported stay in KeepTrack. */
export function DisconnectGmailButton({ address }: { address: string }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger
        render={<Button variant="outline" className="justify-self-start" />}
      >
        Disconnect Gmail
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Disconnect {address}?</AlertDialogTitle>
          <AlertDialogDescription>
            KeepTrack stops reading this mailbox, cancels any import in
            progress, and asks Google to remove its access. Orders already
            imported stay in KeepTrack. Forwarding to your KeepTrack address
            keeps working.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep connected</AlertDialogCancel>
          <OnlineButton
            variant="destructive"
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                const res = await disconnectGmailAction();
                if (res.ok) {
                  setOpen(false);
                  toast.success("Gmail disconnected.");
                } else {
                  toast.error(res.error);
                }
              })
            }
          >
            {pending ? "Disconnecting…" : "Disconnect"}
          </OnlineButton>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
