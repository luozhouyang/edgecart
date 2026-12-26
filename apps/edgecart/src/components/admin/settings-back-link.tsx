import { buttonVariants } from "@/components/ui/button";
import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";

export function SettingsBackLink() {
  return (
    <Link
      to="/admin/settings"
      aria-label="Back to settings"
      title="Back to settings"
      className={buttonVariants({
        variant: "ghost",
        size: "sm",
        className: "w-fit",
      })}
    >
      <ArrowLeft className="h-4 w-4" aria-hidden="true" />
      Back to settings
    </Link>
  );
}
