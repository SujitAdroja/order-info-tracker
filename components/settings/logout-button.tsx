"use client";

import { LogOutIcon } from "lucide-react";
import { signOutAction } from "@/app/actions/auth";
import { clearOfflineData } from "@/components/pwa/service-worker";
import { Button } from "@/components/ui/button";

/** Logs out and removes this device's saved offline dashboard (shared devices). */
export function LogoutButton({ className }: { className?: string }) {
  return (
    <form
      action={signOutAction}
      onSubmit={() => void clearOfflineData()}
      className={className}
    >
      <Button type="submit" variant="outline">
        <LogOutIcon aria-hidden />
        Log out
      </Button>
    </form>
  );
}
