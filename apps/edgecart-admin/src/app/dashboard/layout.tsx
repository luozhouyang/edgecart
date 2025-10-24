"use client";

import { StoreSelector } from "@/components/store/store-selector";
import { Button } from "@/components/ui/button";
import { UserAvatar } from "@/components/user/user-avatar";
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Database,
  History,
  Settings,
  Sliders,
  Star,
} from "lucide-react";
import { useState } from "react";

function Sidebar() {
  const [isPlaygroundExpanded, setIsPlaygroundExpanded] = useState(true);

  return (
    <aside className="fixed left-0 top-0 z-50 h-screen w-64 border-r bg-background">
      <div className="flex h-full flex-col">
        {/* Store selector at top */}
        <div className="p-4 border-b">
          <StoreSelector />
        </div>

        {/* Navigation content */}
        <div className="flex-1 overflow-auto p-4">
          {/* Platform section */}
          <div className="mb-6">
            <h3 className="mb-3 text-sm font-medium text-muted-foreground">
              Platform
            </h3>

            {/* Playground collapsible section */}
            <div className="space-y-1">
              <Button
                variant="ghost"
                className="w-full justify-start p-2 h-auto"
                onClick={() => setIsPlaygroundExpanded(!isPlaygroundExpanded)}
              >
                <div className="flex items-center justify-between w-full">
                  <div className="flex items-center gap-2">
                    <div className="w-5 h-5 bg-black rounded flex items-center justify-center">
                      <div className="w-3 h-2 bg-white rounded-sm" />
                    </div>
                    <span className="font-medium">Playground</span>
                  </div>
                  {isPlaygroundExpanded ? (
                    <ChevronDown className="h-4 w-4" />
                  ) : (
                    <ChevronRight className="h-4 w-4" />
                  )}
                </div>
              </Button>

              {/* Playground sub-items */}
              {isPlaygroundExpanded && (
                <div className="ml-7 space-y-1">
                  <Button variant="ghost" className="w-full justify-start p-2 h-auto text-sm">
                    <History className="h-4 w-4 mr-2" />
                    History
                  </Button>
                  <Button variant="ghost" className="w-full justify-start p-2 h-auto text-sm">
                    <Star className="h-4 w-4 mr-2" />
                    Starred
                  </Button>
                  <Button variant="ghost" className="w-full justify-start p-2 h-auto text-sm">
                    <Settings className="h-4 w-4 mr-2" />
                    Settings
                  </Button>
                </div>
              )}
            </div>
          </div>

          {/* Main navigation items */}
          <div className="space-y-1">
            <Button variant="ghost" className="w-full justify-between p-2 h-auto">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4" />
                <span>Models</span>
              </div>
              <ChevronRight className="h-4 w-4" />
            </Button>

            <Button variant="ghost" className="w-full justify-between p-2 h-auto">
              <div className="flex items-center gap-2">
                <BookOpen className="h-4 w-4" />
                <span>Documentation</span>
              </div>
              <ChevronRight className="h-4 w-4" />
            </Button>

            <Button variant="ghost" className="w-full justify-between p-2 h-auto">
              <div className="flex items-center gap-2">
                <Sliders className="h-4 w-4" />
                <span>Settings</span>
              </div>
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* User avatar at bottom */}
        <div className="p-4 border-t">
          <UserAvatar />
        </div>
      </div>
    </aside>
  );
}

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen bg-gray-50">
      {/* Sidebar */}
      <Sidebar />
      
      {/* Main Content - adjusted for sidebar */}
      <main className="ml-64">
        {children}
      </main>
    </div>
  );
}