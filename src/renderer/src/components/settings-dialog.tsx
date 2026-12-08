import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area";
import type { SettingsUpdate, SidebarViewMode, ThemePreference, UpdateStatus } from "@shared/ipc";
import { autosaveKey, MCP_PORT, parseAutosaveKey } from "@shared/ipc";
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  FolderIcon,
  LayoutGridIcon,
  ListIcon,
  MonitorIcon,
  MoonIcon,
  PaletteIcon,
  PlugIcon,
  SlidersHorizontalIcon,
  SunIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, type CSSProperties, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { FieldLabel } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast";
import { toAppError } from "@/lib/app-error";
import { useStore } from "@/lib/store";
import { useUpdatesStore } from "@/lib/updates";
import { cn } from "@/lib/utils";

const SETTINGS_NAV = [
  {
    label: "Preferences",
    pages: [
      { id: "general", label: "General", icon: SlidersHorizontalIcon },
      { id: "appearance", label: "Appearance", icon: PaletteIcon },
    ],
  },
  {
    label: "Application",
    pages: [
      { id: "storage", label: "Storage", icon: FolderIcon },
      { id: "updates", label: "Updates", icon: DownloadIcon },
      { id: "agents", label: "Agents", icon: PlugIcon },
    ],
  },
] as const;

type SettingsPage = (typeof SETTINGS_NAV)[number]["pages"][number]["id"];

const DEFAULT_PAGE: SettingsPage = "general";

const AUTOSAVE_OPTIONS = [
  { value: "always", label: "Always" },
  { value: autosaveKey({ mode: "interval", ms: 1_000 }), label: "1s" },
  { value: autosaveKey({ mode: "interval", ms: 5_000 }), label: "5s" },
  { value: autosaveKey({ mode: "interval", ms: 15_000 }), label: "15s" },
  { value: autosaveKey({ mode: "interval", ms: 30_000 }), label: "30s" },
  { value: "off", label: "Off" },
];

const THEME_OPTIONS: { value: ThemePreference; label: string; icon: LucideIcon }[] = [
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
  { value: "system", label: "System", icon: MonitorIcon },
];

const SIDEBAR_LAYOUT_OPTIONS: { value: SidebarViewMode; label: string; icon: LucideIcon }[] = [
  { value: "list", label: "List", icon: ListIcon },
  { value: "detailed", label: "Detailed", icon: LayoutGridIcon },
];

const MCP_ENDPOINT = `http://127.0.0.1:${MCP_PORT}/mcp`;

const MCP_SETUP_PROMPT = `Set up the xcalidraw MCP server for this agent.

Run:
npx add-mcp ${MCP_ENDPOINT} --transport http --name xcalidraw

Then use the xcalidraw tools to read and edit my open drawing.`;

const INK_LIGHT = "#26262c";
const INK_DARK = "#edecf1";

const SKETCH_STROKE = {
  fill: "none",
  strokeLinecap: "round",
  strokeLinejoin: "round",
  strokeWidth: 1,
} as const;

const CIRCLE_PATH =
  "M28.5 16.6c1.8 5.2-2.3 9.6-8 9.9-5.6.3-10.3-3-10.6-7.8C9.6 14 14 10.3 19.6 10c5.6-.3 7.4 2.6 8.9 6.6";
const ARROW_PATH = "M31 21.5c4.6 1.9 9.4 1.4 13.6-1.6";
const ARROW_HEAD_PATH = "M44.6 19.9l-4-.4m4 .4-1.2 3.7";
const SQUARE_PATH = "M50.5 11.8l10.8-1.2 1.4 10.4-10.9 1.3z";

type SketchProps = {
  ink: string;
};

const Sketch = ({ ink }: SketchProps) => (
  <g transform="translate(0 5)">
    <path {...SKETCH_STROKE} stroke={ink} d={CIRCLE_PATH} />
    <path {...SKETCH_STROKE} stroke={ink} d={ARROW_PATH} />
    <path {...SKETCH_STROKE} stroke={ink} d={ARROW_HEAD_PATH} />
    <path {...SKETCH_STROKE} stroke={ink} d={SQUARE_PATH} />
  </g>
);

const SplitSketch = () => (
  <svg viewBox="0 0 72 44" aria-hidden className="block h-auto w-full">
    <rect width="36" height="44" fill="#ffffff" />
    <rect x="36" width="36" height="44" fill="#141419" />
    <g transform="translate(0 5)">
      <path {...SKETCH_STROKE} stroke={INK_LIGHT} d={CIRCLE_PATH} />
      <path {...SKETCH_STROKE} stroke={INK_LIGHT} d="M31 21.5c1.7.7 3.3 1.1 5 1.2" />
      <path {...SKETCH_STROKE} stroke={INK_DARK} d="M36 22.7c3 .3 5.9-.6 8.6-2.8" />
      <path {...SKETCH_STROKE} stroke={INK_DARK} d={ARROW_HEAD_PATH} />
      <path {...SKETCH_STROKE} stroke={INK_DARK} d={SQUARE_PATH} />
    </g>
  </svg>
);

type ThemePreviewProps = {
  value: ThemePreference;
};

const ThemePreview = ({ value }: ThemePreviewProps) => {
  if (value === "light") {
    return (
      <svg viewBox="0 0 72 44" aria-hidden className="block h-auto w-full">
        <rect width="72" height="44" fill="#ffffff" />
        <Sketch ink={INK_LIGHT} />
      </svg>
    );
  }

  if (value === "dark") {
    return (
      <svg viewBox="0 0 72 44" aria-hidden className="block h-auto w-full">
        <rect width="72" height="44" fill="#141419" />
        <Sketch ink={INK_DARK} />
      </svg>
    );
  }

  return <SplitSketch />;
};

type SettingsGroupProps = {
  title: string;
  children: ReactNode;
};

const SettingsGroup = ({ title, children }: SettingsGroupProps) => (
  <section className="mb-5 last:mb-0">
    <h3 className="text-foreground/80 mb-1.5 pl-4 text-xs font-medium">{title}</h3>
    <div className="bg-card divide-y overflow-hidden rounded-lg border">{children}</div>
  </section>
);

type SettingsRowProps = {
  title: ReactNode;
  description?: ReactNode;
  control?: ReactNode;
  children?: ReactNode;
  stack?: boolean;
};

const SettingsRow = ({
  title,
  description,
  control,
  children,
  stack = false,
}: SettingsRowProps) => (
  <div
    className={cn(
      "flex gap-4 px-4 py-3",
      stack
        ? "flex-col items-start sm:flex-row sm:items-center sm:justify-between"
        : "items-center justify-between",
    )}
  >
    <div className="min-w-0 flex-1">
      <div className="text-[13px] font-medium">{title}</div>
      {description ? (
        <div className="text-muted-foreground mt-0.5 text-xs leading-relaxed">{description}</div>
      ) : null}
      {children ? <div className="mt-2">{children}</div> : null}
    </div>
    {control ? (
      <div className={cn("flex shrink-0 items-center gap-2", stack && "w-full sm:w-auto")}>
        {control}
      </div>
    ) : null}
  </div>
);

type SegmentedOption<T extends string> = {
  value: T;
  label: string;
  icon?: LucideIcon;
};

type SegmentedControlProps<T extends string> = {
  id: string;
  label: string;
  value: T;
  options: readonly SegmentedOption<T>[];
  onValueChange: (value: T) => void;
  className?: string;
};

const SegmentedControl = <T extends string>({
  id,
  label,
  value,
  options,
  onValueChange,
  className,
}: SegmentedControlProps<T>) => {
  const activeIndex = options.findIndex((option) => option.value === value);

  return (
    <RadioGroup
      aria-label={label}
      value={value}
      onValueChange={(next) => {
        const option = options.find((candidate) => candidate.value === next);
        if (option) onValueChange(option.value);
      }}
      className={cn(
        "bg-muted/50 has-[:focus-visible]:ring-ring/50 relative grid gap-1 rounded-xl border p-1 has-[:focus-visible]:ring-2",
        className,
      )}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((option) => {
        const Icon = option.icon;

        return (
          <Label
            key={option.value}
            htmlFor={`${id}-${option.value}`}
            className="text-foreground relative z-10 flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg px-1 py-1.5 text-[10.5px] font-medium select-none"
          >
            {Icon ? <Icon className="size-3.5 shrink-0" /> : null}
            <span className="truncate">{option.label}</span>
            <span className="sr-only">
              <RadioGroupItem value={option.value} id={`${id}-${option.value}`} />
            </span>
          </Label>
        );
      })}
      <span
        aria-hidden
        className="seg-thumb"
        style={
          {
            transform: `translateX(calc(${activeIndex * 100}% + ${activeIndex * 4}px))`,
            opacity: activeIndex >= 0 ? 1 : 0,
            "--seg-cols": options.length,
            "--seg-gap-total": `${(options.length - 1) * 4}px`,
          } as CSSProperties
        }
      />
    </RadioGroup>
  );
};

const useUpdateSetting = () => {
  const updateSettings = useStore((s) => s.updateSettings);
  return async (update: SettingsUpdate) => {
    try {
      await updateSettings(update);
    } catch (error) {
      toast.add({ title: toAppError(error, "settings").detail, type: "error" });
    }
  };
};

const clampPercent = (percent: number) =>
  Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;

const assertNever = (value: never): never => {
  throw new Error(`Unexpected value: ${String(value)}`);
};

const describeStatus = (status: UpdateStatus) => {
  switch (status.state) {
    case "idle":
      return { description: "Check for a new version of xcalidraw.", action: "Check now" as const };
    case "available":
      return {
        description: `Version ${status.version} is available to download.`,
        action: "Download" as const,
      };
    case "downloading":
      return {
        description: `Downloading ${status.version}… ${Math.round(clampPercent(status.percent))}%`,
        action: null,
      };
    case "downloaded":
      return {
        description: `Version ${status.version} is ready to install.`,
        action: "Restart to update" as const,
      };
    case "installing":
      return { description: `Installing ${status.version}…`, action: null };
    case "error":
      return {
        description: `The last check failed. ${status.message}`,
        action: "Try again" as const,
      };
    default:
      return assertNever(status);
  }
};

const reportFailure = (title: string, error: unknown) => {
  toast.add({
    title,
    description: toAppError(error, "unexpected").detail,
    type: "error",
  });
};

const GeneralPage = () => {
  const settings = useStore((s) => s.settings);
  const updateSetting = useUpdateSetting();

  const handleAutosaveChange = (value: string) => {
    const setting = parseAutosaveKey(value);
    if (setting) void updateSetting({ autosave: setting });
  };

  return (
    <>
      <SettingsGroup title="Editing">
        <SettingsRow title="Autosave">
          <SegmentedControl
            id="autosave"
            label="Autosave"
            value={autosaveKey(settings.autosave)}
            options={AUTOSAVE_OPTIONS}
            onValueChange={handleAutosaveChange}
            className="w-full"
          />
        </SettingsRow>
      </SettingsGroup>
      <SettingsGroup title="Startup">
        <SettingsRow
          title="Reopen last drawing"
          description="Open the most recent drawing on launch."
          control={
            <Switch
              aria-label="Reopen last drawing"
              checked={settings.reopenLastDrawing}
              onCheckedChange={(value) => void updateSetting({ reopenLastDrawing: value })}
            />
          }
        />
        <SettingsRow
          title="Show recent drawings"
          description="Show recent drawings in the home screen."
          control={
            <Switch
              aria-label="Show recent drawings"
              checked={settings.showRecents}
              onCheckedChange={(value) => void updateSetting({ showRecents: value })}
            />
          }
        />
      </SettingsGroup>
    </>
  );
};

const AppearancePage = () => {
  const settings = useStore((s) => s.settings);
  const updateSetting = useUpdateSetting();

  return (
    <>
      <SettingsGroup title="Theme">
        <div className="p-2.5">
          <RadioGroup
            aria-label="Theme"
            value={settings.theme}
            onValueChange={(value) => {
              const option = THEME_OPTIONS.find((candidate) => candidate.value === value);
              if (option) void updateSetting({ theme: option.value });
            }}
            className="grid grid-cols-3 gap-2.5"
          >
            {THEME_OPTIONS.map((option) => {
              const Icon = option.icon;

              return (
                <FieldLabel
                  key={option.value}
                  htmlFor={`theme-${option.value}`}
                  className="bg-card has-[button[data-checked]]:border-primary hover:border-foreground/25 has-[button:focus-visible]:border-ring has-[button:focus-visible]:ring-ring/50 flex w-full cursor-pointer flex-col gap-0 overflow-hidden rounded-lg border text-left shadow-none transition-colors has-[button:focus-visible]:ring-1"
                >
                  <span className="relative block">
                    <ThemePreview value={option.value} />
                    {settings.theme === option.value && (
                      <span className="bg-primary text-primary-foreground absolute top-1.5 right-1.5 flex size-5 items-center justify-center rounded-full">
                        <CheckIcon className="size-3" />
                      </span>
                    )}
                  </span>
                  <span className="flex items-center justify-center gap-1.5 py-2 text-xs font-medium">
                    <Icon className="text-muted-foreground size-3.5" />
                    {option.label}
                  </span>
                  <span className="sr-only">
                    <RadioGroupItem value={option.value} id={`theme-${option.value}`} />
                  </span>
                </FieldLabel>
              );
            })}
          </RadioGroup>
        </div>
      </SettingsGroup>
      <SettingsGroup title="Library">
        <SettingsRow
          title="Sidebar layout"
          description="Show drawings as a plain list or with details."
          control={
            <SegmentedControl
              id="sidebar-layout"
              label="Sidebar layout"
              value={settings.sidebarView}
              options={SIDEBAR_LAYOUT_OPTIONS}
              onValueChange={(value) => void updateSetting({ sidebarView: value })}
              className="w-[188px]"
            />
          }
        />
      </SettingsGroup>
    </>
  );
};

const StoragePage = () => {
  const drawings = useStore((s) => s.drawings);
  const pickAndSwitchFolder = useStore((s) => s.pickAndSwitchFolder);
  const [pickingFolder, setPickingFolder] = useState(false);

  const handleChangeFolder = async () => {
    setPickingFolder(true);
    try {
      await pickAndSwitchFolder();
    } finally {
      setPickingFolder(false);
    }
  };

  return (
    <SettingsGroup title="Drawings folder">
      <SettingsRow
        stack
        title="Folder"
        description={
          <span className="font-mono break-all" title={drawings?.path ?? undefined}>
            {drawings?.displayPath ?? "Not set"}
          </span>
        }
        control={
          <Button
            variant="secondary"
            size="sm"
            className="bevel"
            disabled={pickingFolder}
            onClick={() => void handleChangeFolder()}
          >
            <FolderIcon className="size-3.5" />
            {pickingFolder ? "Choosing…" : "Change folder"}
          </Button>
        }
      />
    </SettingsGroup>
  );
};

const UpdatesPage = () => {
  const settings = useStore((s) => s.settings);
  const updateSetting = useUpdateSetting();
  const updateStatus = useUpdatesStore((s) => s.status);
  const updatePresentation = describeStatus(updateStatus);

  const runUpdateAction = () => {
    if (updateStatus.state === "available") {
      void window.api.updates
        .download()
        .catch((error: unknown) => reportFailure("Couldn’t download the update", error));
      return;
    }

    if (updateStatus.state === "downloaded") {
      void window.api.updates
        .install()
        .catch((error: unknown) => reportFailure("Couldn’t install the update", error));
      return;
    }

    void window.api.updates
      .check()
      .catch((error: unknown) => reportFailure("Couldn’t check for updates", error));
  };

  return (
    <>
      <SettingsGroup title="Version">
        <SettingsRow
          title="xcalidraw"
          description={updatePresentation.description}
          control={
            updatePresentation.action ? (
              <Button variant="secondary" size="sm" className="bevel" onClick={runUpdateAction}>
                {updatePresentation.action}
              </Button>
            ) : null
          }
        />
      </SettingsGroup>
      <SettingsGroup title="Automatic updates">
        <SettingsRow
          title="Download updates automatically"
          description="Fetch new versions in the background and install them on quit."
          control={
            <Switch
              aria-label="Download updates automatically"
              checked={settings.autoDownloadUpdates}
              onCheckedChange={(value) => void updateSetting({ autoDownloadUpdates: value })}
            />
          }
        />
      </SettingsGroup>
    </>
  );
};

const AgentsPage = () => {
  const settings = useStore((s) => s.settings);
  const updateSetting = useUpdateSetting();

  const copySetupPrompt = () => {
    void navigator.clipboard.writeText(MCP_SETUP_PROMPT).then(
      () => toast.add({ title: "Setup prompt copied", type: "success" }),
      () => toast.add({ title: "Couldn’t copy the setup prompt", type: "error" }),
    );
  };

  return (
    <SettingsGroup title="MCP server">
      <SettingsRow
        title="Enable MCP server"
        description="Listens on localhost only while xcalidraw is running."
        control={
          <Switch
            aria-label="Enable MCP server"
            checked={settings.mcpServer}
            onCheckedChange={(value) => void updateSetting({ mcpServer: value })}
          />
        }
      />
      {settings.mcpServer ? (
        <SettingsRow
          title="Agent setup"
          description="Copy a prompt to connect your AI agent over MCP."
          control={
            <Button variant="secondary" size="sm" className="bevel" onClick={copySetupPrompt}>
              <CopyIcon className="size-3.5" />
              Copy prompt
            </Button>
          }
        />
      ) : null}
    </SettingsGroup>
  );
};

type SettingsPageContentProps = {
  page: SettingsPage;
};

const SettingsPageContent = ({ page }: SettingsPageContentProps) => {
  switch (page) {
    case "general":
      return <GeneralPage />;
    case "appearance":
      return <AppearancePage />;
    case "storage":
      return <StoragePage />;
    case "updates":
      return <UpdatesPage />;
    case "agents":
      return <AgentsPage />;
    default:
      return assertNever(page);
  }
};

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export const SettingsDialog = ({ open, onOpenChange }: Props) => {
  const [page, setPage] = useState<SettingsPage>(DEFAULT_PAGE);
  const [wasOpen, setWasOpen] = useState(open);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setPage(DEFAULT_PAGE);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="group/dialog flex h-[85svh] max-h-[560px] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl"
      >
        <div className="flex h-12 shrink-0 items-center justify-between border-b pr-2 pl-4">
          <DialogTitle className="text-sm font-semibold">Settings</DialogTitle>
          <DialogClose aria-label="Close" render={<Button variant="ghost" size="icon-sm" />}>
            <XIcon />
          </DialogClose>
        </div>

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          <nav
            aria-label="Settings pages"
            className="flex shrink-0 gap-1 overflow-x-auto border-b p-2 md:w-[206px] md:flex-col md:overflow-visible md:border-r md:border-b-0 md:p-3"
          >
            {SETTINGS_NAV.map((group) => (
              <div key={group.label} className="contents md:mt-2 md:block md:first:mt-0">
                <p className="text-muted-foreground/60 hidden px-2 pb-1.5 text-xs font-medium md:block">
                  {group.label}
                </p>
                {group.pages.map((entry) => {
                  const Icon = entry.icon;
                  const active = entry.id === page;

                  return (
                    <button
                      key={entry.id}
                      type="button"
                      aria-current={active ? "page" : undefined}
                      onClick={() => setPage(entry.id)}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-[12.5px] whitespace-nowrap transition-colors",
                        active
                          ? "bg-muted text-foreground font-medium"
                          : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                      )}
                    >
                      <Icon className="size-3.5 shrink-0" />
                      {entry.label}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col p-4">
            <ScrollAreaPrimitive.Root className="relative flex min-h-0 flex-1 flex-col">
              <ScrollAreaPrimitive.Viewport className="min-h-0 w-full flex-1">
                <SettingsPageContent page={page} />
              </ScrollAreaPrimitive.Viewport>
              <ScrollAreaPrimitive.Scrollbar
                orientation="vertical"
                className="absolute top-1 right-1 bottom-1 flex w-1.5 touch-none rounded-full opacity-0 transition-opacity select-none group-hover/dialog:opacity-100"
              >
                <ScrollAreaPrimitive.Thumb className="bg-border-quiet hover:bg-border-strong flex-1 rounded-full" />
              </ScrollAreaPrimitive.Scrollbar>
            </ScrollAreaPrimitive.Root>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
