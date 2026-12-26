"use client";

import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "cn";

interface LanguageSelectProps {
  value: string;
  locales: readonly string[];
  onValueChange: (locale: string) => void;
  className?: string;
}

export function LanguageSelect({
  value,
  locales,
  onValueChange,
  className,
}: LanguageSelectProps) {
  const options = locales.map((locale) => ({
    label: locale.toUpperCase(),
    value: locale,
  }));

  return (
    <Select
      items={options}
      value={value}
      onValueChange={(next) => {
        if (typeof next === "string") {
          onValueChange(next);
        }
      }}
    >
      <SelectTrigger
        size="sm"
        aria-label="Language"
        data-slot="language-select"
        className={cn("h-8 w-20 text-xs", className)}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        <SelectGroup>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
