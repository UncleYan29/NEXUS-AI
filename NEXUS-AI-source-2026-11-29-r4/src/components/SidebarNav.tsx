import { ImageSlotButton } from './ImageSlots';
import React from 'react';
import {
  BookOpen,
  Compass,
  Cpu,
  FolderKanban,
  MessageSquare,
  Plus,
  Settings,
  Trash2,
  Wand2,
  Wrench, Puzzle } from 'lucide-react';
import { NexusNavSection, NexusThread } from '../types/nexus';

interface SidebarNavProps {
  activeSection: NexusNavSection;
  onSelectSection: (section: NexusNavSection) => void;
  threads: NexusThread[];
  activeThreadId: string | null;
  onSelectThread: (threadId: string) => void;
  onDeleteThread: (threadId: string) => void;
  onNewChat: () => void;
}

const NAV_ITEMS: { id: NexusNavSection; label: string; icon: React.ReactNode }[] = [
  { id: 'chat', label: 'Chat', icon: <MessageSquare className="h-4 w-4" /> },
  { id: 'explore', label: 'Explore', icon: <Compass className="h-4 w-4" /> },
  { id: 'projects', label: 'Projects', icon: <FolderKanban className="h-4 w-4" /> },
  { id: 'models', label: 'Models', icon: <Cpu className="h-4 w-4" /> },
  { id: 'knowledge', label: 'Knowledge', icon: <BookOpen className="h-4 w-4" /> },
  { id: 'tools', label: 'Tools', icon: <Wrench className="h-4 w-4" /> },
  { id: 'plugins', label: 'Plugins', icon: <Puzzle className="h-4 w-4" /> },
  { id: 'skills', label: 'Skills', icon: <Wand2 className="h-4 w-4" /> },
  { id: 'settings', label: 'Settings', icon: <Settings className="h-4 w-4" /> },
];

export const SidebarNav: React.FC<SidebarNavProps> = ({
  activeSection,
  onSelectSection,
  threads,
  activeThreadId,
  onSelectThread,
  onDeleteThread,
  onNewChat,
}) => {
  return (
    <aside
      aria-label="Primary sidebar navigation"
      className="nexus-panel flex w-[228px] shrink-0 flex-col justify-between border-r border-[#162d54]/70"
    >
      <div className="flex min-h-0 flex-1 flex-col px-2.5 pt-3">
        {/* Primary Navigation Links */}
        <nav aria-label="Workspace views" className="space-y-1">
          {NAV_ITEMS.map((item) => {
            const isActive = activeSection === item.id;
            return (
              <div key={item.id} className="group/slot relative">
              <button
                type="button"
                onClick={() => onSelectSection(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative flex w-full items-center gap-3 overflow-hidden rounded-lg px-2.5 py-2 text-left text-[13px] font-medium transition-all focus-visible:outline-2 focus-visible:outline-sky-400 ${
                  isActive
                    ? 'border border-[#2381be]/85 bg-gradient-to-r from-[#0c3768]/85 via-[#092447]/75 to-[#061329]/60 text-white shadow-[0_0_18px_rgba(14,165,233,0.25)]'
                    : 'border border-transparent text-slate-200 hover:bg-[#0b162b]/55 hover:text-white'
                }`}
              >
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-y-1.5 left-0 w-[3px] rounded-r-full bg-[#38bdf8] shadow-[0_0_10px_rgba(56,189,248,0.9)]"
                  />
                )}
                <span
                  className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-all ${
                    isActive
                      ? 'bg-[#00b4ff] text-[#031124] shadow-[0_0_14px_rgba(0,180,255,0.75)]'
                      : 'text-slate-300'
                  }`}
                >
                  {item.icon}
                </span>
                <span className="truncate">{item.label}</span>
              </button>
              <ImageSlotButton
                slot={`tab:${item.id}`}
                label={`${item.label} background`}
                maxWidth={2560}
                className="absolute right-1.5 top-1/2 -translate-y-1/2"
              />
              </div>
            );
          })}
        </nav>

        {/* RECENT Conversations Section */}
        <div className="mt-5 flex min-h-0 flex-1 flex-col border-t border-[#142847]/70 pt-3">
          <div className="mb-2 flex items-center justify-between px-2">
            <span className="text-[10px] font-semibold tracking-[0.16em] text-slate-300">
              RECENT
            </span>
            <button
              type="button"
              onClick={onNewChat}
              aria-label="Start new conversation"
              title="New conversation"
              className="flex h-5 w-5 items-center justify-center rounded border border-[#1d3b6b] bg-[#09152a]/70 text-sky-400 transition-colors hover:border-sky-400 hover:bg-[#0e2242]"
            >
              <Plus className="h-3 w-3" />
            </button>
          </div>

          <div className="studio-scroll flex-1 space-y-1 overflow-y-auto pr-0.5">
            {threads.length === 0 ? (
              <div className="px-2 py-3 text-[11px] text-slate-400">
                No conversations yet.
              </div>
            ) : (
              threads.map((thread) => {
                const selected = activeSection === 'chat' && thread.id === activeThreadId;
                return (
                  <div
                    key={thread.id}
                    className={`group relative flex w-full items-center rounded-lg transition-colors ${
                      selected
                        ? 'border border-[#1f487d]/85 bg-[#0b1f3d]/65 text-white'
                        : 'border border-transparent text-slate-200 hover:bg-[#091529]/55 hover:text-white'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelectThread(thread.id);
                        onSelectSection('chat');
                      }}
                      aria-current={selected ? 'true' : undefined}
                      className="flex min-w-0 flex-1 items-start gap-2.5 px-2.5 py-2 text-left focus-visible:outline-2 focus-visible:outline-sky-400 sm:group-hover:pr-8 sm:group-focus-within:pr-8"
                    >
                      <MessageSquare
                        className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                          selected ? 'text-sky-400' : 'text-slate-400 group-hover:text-slate-200'
                        }`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[12px] font-medium leading-tight">
                          {thread.title}
                        </div>
                        <div className="mt-0.5 truncate text-[10px] text-slate-400">
                          {thread.dateLabel}
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => onDeleteThread(thread.id)}
                      aria-label={`Delete conversation ${thread.title}`}
                      title={`Delete ${thread.title}`}
                      className="mr-1.5 flex h-6 w-6 shrink-0 items-center justify-center rounded text-slate-400 opacity-60 transition-all hover:bg-rose-500/20 hover:text-rose-300 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-rose-400 sm:pointer-events-none sm:absolute sm:right-1.5 sm:mr-0 sm:opacity-0 sm:group-hover:pointer-events-auto sm:group-hover:opacity-100 sm:group-focus-within:pointer-events-auto sm:group-focus-within:opacity-100"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Bottom Tagline matching screenshot */}
      <div className="border-t border-[#142847]/55 px-4 py-3">
        <div className="text-[10px] font-medium leading-snug tracking-[0.22em] text-slate-300">
          HUMANITY
          <br />
          AMPLIFIED
        </div>
      </div>
    </aside>
  );
};
