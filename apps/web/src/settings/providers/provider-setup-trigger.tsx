import type { Ref } from "react";
import { Toolbar } from "@base-ui/react/toolbar";
import { Button } from "@/components/ui/button";
import { DialogTrigger } from "@/components/ui/dialog";

export function ProviderSetupTrigger({
  trigger,
  nested,
  toolbar,
  hidden,
  onClick,
}: {
  trigger: Ref<HTMLButtonElement>;
  nested: boolean;
  toolbar: boolean;
  hidden: boolean;
  onClick: () => void;
}) {
  if (hidden) return null;
  return (
    <DialogTrigger
      render={
        <Button ref={trigger} type="button" render={toolbar ? <Toolbar.Button /> : undefined} />
      }
      onClick={onClick}
    >
      {nested ? "Add provider" : "Provider management"}
    </DialogTrigger>
  );
}
