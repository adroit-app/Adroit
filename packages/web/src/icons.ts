// The icons the page draws: Tabler's, as Adroit draws its own.

import alertTriangle from "@tabler/icons/outline/alert-triangle.svg?raw";
import arrowForwardUp from "@tabler/icons/outline/arrow-forward-up.svg?raw";
import arrowLeft from "@tabler/icons/outline/arrow-left.svg?raw";
import arrowRight from "@tabler/icons/outline/arrow-right.svg?raw";
import arrowUp from "@tabler/icons/outline/arrow-up.svg?raw";
import bell from "@tabler/icons/outline/bell.svg?raw";
import check from "@tabler/icons/outline/check.svg?raw";
import chevronDown from "@tabler/icons/outline/chevron-down.svg?raw";
import chevronRight from "@tabler/icons/outline/chevron-right.svg?raw";
import circle from "@tabler/icons/outline/circle.svg?raw";
import circleCheck from "@tabler/icons/outline/circle-check.svg?raw";
import circleDot from "@tabler/icons/outline/circle-dot.svg?raw";
import code from "@tabler/icons/outline/code.svg?raw";
import cpu from "@tabler/icons/outline/cpu.svg?raw";
import database from "@tabler/icons/outline/database.svg?raw";
import deviceDesktop from "@tabler/icons/outline/device-desktop.svg?raw";
import file from "@tabler/icons/outline/file.svg?raw";
import fileText from "@tabler/icons/outline/file-text.svg?raw";
import files from "@tabler/icons/outline/files.svg?raw";
import filter from "@tabler/icons/outline/filter.svg?raw";
import folder from "@tabler/icons/outline/folder.svg?raw";
import folderOpen from "@tabler/icons/outline/folder-open.svg?raw";
import gauge from "@tabler/icons/outline/gauge.svg?raw";
import gitBranch from "@tabler/icons/outline/git-branch.svg?raw";
import gitCommit from "@tabler/icons/outline/git-commit.svg?raw";
import gitMerge from "@tabler/icons/outline/git-merge.svg?raw";
import gitPullRequest from "@tabler/icons/outline/git-pull-request.svg?raw";
import gitPullRequestDraft from "@tabler/icons/outline/git-pull-request-draft.svg?raw";
import gpu from "@tabler/icons/outline/gpu.svg?raw";
import keyboard from "@tabler/icons/outline/keyboard.svg?raw";
import layoutDashboard from "@tabler/icons/outline/layout-dashboard.svg?raw";
import layoutSidebar from "@tabler/icons/outline/layout-sidebar.svg?raw";
import layoutSidebarRight from "@tabler/icons/outline/layout-sidebar-right.svg?raw";
import link from "@tabler/icons/outline/link.svg?raw";
import listCheck from "@tabler/icons/outline/list-check.svg?raw";
import loader from "@tabler/icons/outline/loader-2.svg?raw";
import memory from "@tabler/icons/outline/memory.svg?raw";
import message from "@tabler/icons/outline/message.svg?raw";
import messagePlus from "@tabler/icons/outline/message-plus.svg?raw";
import moon from "@tabler/icons/outline/moon.svg?raw";
import palette from "@tabler/icons/outline/palette.svg?raw";
import pencil from "@tabler/icons/outline/pencil.svg?raw";
import playerSkipForward from "@tabler/icons/outline/player-skip-forward.svg?raw";
import plus from "@tabler/icons/outline/plus.svg?raw";
import puzzle from "@tabler/icons/outline/puzzle.svg?raw";
import refresh from "@tabler/icons/outline/refresh.svg?raw";
import search from "@tabler/icons/outline/search.svg?raw";
import settings from "@tabler/icons/outline/settings.svg?raw";
import terminal from "@tabler/icons/outline/terminal-2.svg?raw";
import x from "@tabler/icons/outline/x.svg?raw";

const SVGS = {
  "list-check": listCheck,
  "alert-triangle": alertTriangle,
  "arrow-left": arrowLeft,
  "arrow-right": arrowRight,
  "arrow-up": arrowUp,
  "arrow-forward-up": arrowForwardUp,
  bell,
  check,
  "chevron-down": chevronDown,
  "chevron-right": chevronRight,
  circle,
  moon,
  "circle-check": circleCheck,
  "circle-dot": circleDot,
  code,
  terminal,
  cpu,
  database,
  "device-desktop": deviceDesktop,
  file,
  "file-text": fileText,
  files,
  gauge,
  keyboard,
  "layout-dashboard": layoutDashboard,
  filter,
  folder,
  "folder-open": folderOpen,
  "git-branch": gitBranch,
  "git-commit": gitCommit,
  "git-merge": gitMerge,
  "git-pull-request": gitPullRequest,
  "git-pull-request-draft": gitPullRequestDraft,
  gpu,
  "layout-sidebar": layoutSidebar,
  "layout-sidebar-right": layoutSidebarRight,
  link,
  loader,
  memory,
  message,
  "message-plus": messagePlus,
  "player-skip-forward": playerSkipForward,
  plus,
  palette,
  pencil,
  puzzle,
  refresh,
  search,
  settings,
  x,
};

export type IconName = keyof typeof SVGS;

/** `name` drawn `size` pixels square, in the colour of the text around it. */
export function icon(name: IconName, size = 14): HTMLElement {
  const span = document.createElement("span");
  span.className = `icon icon-${name}`;
  span.style.setProperty("--icon", `${size}px`);
  span.innerHTML = SVGS[name];
  span.querySelector("svg")?.setAttribute("aria-hidden", "true");
  return span;
}
