'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { cn } from '@/app/lib/utils';
import { ChevronRight, FileX, Workflow, X } from 'lucide-react';
import { formatSnapshotLink } from '@/app/graph/snapshot';
import { getWorkspaceLabel } from '@/app/graph';
import type { WorkspaceSummary } from '@/app/types';
import { Button } from '@/app/components/ui/button';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/app/components/ui/empty';
import { Separator } from '@/app/components/ui/separator';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/app/components/ui/tooltip';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuAction,
  SidebarMenuSkeleton,
  SidebarMenuItem,
  useSidebar,
} from '@/app/components/ui/sidebar';
import { AppContext } from '@/app';
import VersionTree, { type VersionTreeItem } from './versiontree';
import {
  APP_LICENSE,
  APP_VERSION,
  CURRENT_YEAR,
  EMPTY_GRAPHS,
  FOOTER_SUPPORTED_DIAGRAMS,
  OSS_ADDITIONAL_CREDITS,
  OSS_CREDITS,
  OSS_FRAMEWORK_CREDITS,
  REPOSITORY_URL,
} from './constants';

type WorkspaceRowProps = {
  workspace: WorkspaceSummary;
  navigation: ReturnType<typeof useWorkspaceNavigation>;
};

export function WorkspaceSidebar() {
  return (
    <Sidebar>
      <WorkspaceSidebarHeader />
      <WorkspaceList />
      <WorkspaceCredits />
    </Sidebar>
  );
}

function WorkspaceList() {
  const root = useRef<HTMLDivElement>(null);
  const workspaces = AppContext.useSelector((state) => state.context.workspaces);
  const navigation = useWorkspaceNavigation();
  const items = workspaces.map((workspace) => (
    <WorkspaceRow key={workspace.id} workspace={workspace} navigation={navigation} />
  ));
  const isEmpty = workspaces.length === 0;
  const empty = isEmpty ? <WorkspaceEmptyState /> : null;
  return (
    <SidebarContent className="overflow-hidden">
      <SidebarGroup className="min-h-0 flex-1">
        <SidebarGroupLabel asChild>
          <h2>Saved graphs</h2>
        </SidebarGroupLabel>
        <SidebarGroupContent ref={root} className="min-h-0 flex-1 overflow-y-auto">
          <nav aria-label="Saved graphs">
            {empty}
            <SidebarMenu>
              {items}
              <WorkspacePagination root={root} />
            </SidebarMenu>
          </nav>
        </SidebarGroupContent>
      </SidebarGroup>
    </SidebarContent>
  );
}

function WorkspaceRow({ workspace, navigation }: WorkspaceRowProps) {
  const control = workspace.shared ? (
    <SharedWorkspaceControl workspace={workspace} navigation={navigation} />
  ) : (
    <LocalWorkspaceControl workspace={workspace} navigation={navigation} />
  );
  return (
    <SidebarMenuItem>
      {control}
      <WorkspaceVersionHistory workspace={workspace} navigation={navigation} />
    </SidebarMenuItem>
  );
}

function SharedWorkspaceControl({ workspace, navigation }: WorkspaceRowProps) {
  const { activeId, disabled, handleWorkspaceClick } = navigation;
  const label = getWorkspaceLabel(workspace);
  const isActive = workspace.id === activeId;
  const sharedUrl = workspace.shared ? formatSnapshotLink(workspace.shared) : undefined;
  const href = disabled ? undefined : sharedUrl;
  const toggle = () => handleWorkspaceClick(workspace.id);
  const action = isActive ? (
    <SidebarMenuAction
      disabled={disabled}
      aria-label="Toggle local version history"
      onClick={toggle}
    >
      <ChevronRight aria-hidden="true" />
    </SidebarMenuAction>
  ) : null;
  return (
    <>
      <SidebarMenuButton asChild isActive={isActive} title={label}>
        <a href={href} aria-disabled={disabled}>
          <Workflow aria-hidden="true" />
          <span>{label}</span>
        </a>
      </SidebarMenuButton>
      {action}
    </>
  );
}

function LocalWorkspaceControl({ workspace, navigation }: WorkspaceRowProps) {
  const { activeId, disabled, versionHistoryOpen, handleWorkspaceClick } = navigation;
  const label = getWorkspaceLabel(workspace);
  const isActive = workspace.id === activeId;
  return (
    <SidebarMenuButton
      aria-expanded={isActive ? versionHistoryOpen : false}
      disabled={disabled}
      isActive={isActive}
      onClick={() => handleWorkspaceClick(workspace.id)}
      title={label}
      type="button"
    >
      <ChevronRight
        aria-hidden="true"
        className={cn('transition-transform', isActive && versionHistoryOpen && 'rotate-90')}
      />
      <Workflow aria-hidden="true" />
      <span>{label}</span>
    </SidebarMenuButton>
  );
}

function WorkspacePagination({ root }: { root: RefObject<HTMLDivElement | null> }) {
  const target = useRef<HTMLLIElement>(null);
  const loading = AppContext.useSelector((state) => state.hasTag('listingSnapshots'));
  const error = AppContext.useSelector((state) => state.context.catalogError);
  const canLoad = AppContext.useSelector((state) => state.can({ type: 'remote.list' }));
  const indicator = loading ? (
    <div role="status" aria-label="Loading saved diagrams">
      <SidebarMenuSkeleton showIcon />
    </div>
  ) : (
    <SidebarMenuSkeleton showIcon className="invisible" aria-hidden="true" />
  );
  const hasMore = loading || canLoad;
  const progress = hasMore ? indicator : null;
  const failure = error ? <EmptyDescription role="alert">{error}</EmptyDescription> : null;
  useWorkspaceEndObserver(root, target);
  return (
    <SidebarMenuItem ref={target}>
      {failure}
      {progress}
    </SidebarMenuItem>
  );
}

function useWorkspaceEndObserver(
  root: RefObject<HTMLDivElement | null>,
  target: RefObject<HTMLLIElement | null>,
) {
  const actor = AppContext.useActorRef();
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const element = target.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.some(
          (entry) => entry.isIntersecting && entry.intersectionRatio === 1,
        );
        const scrolled = (root.current?.scrollTop ?? 0) > 0;
        const reachedEnd = visible && scrolled;
        if (!reachedEnd) return;
        const snapshot = actor.getSnapshot();
        const hasFirstBatch = snapshot.context.workspaces.length >= 20;
        if (!hasFirstBatch) return;
        const canLoad = snapshot.can({ type: 'remote.list' });
        if (canLoad) actor.send({ type: 'remote.list' });
      },
      { root: root.current, threshold: 1 },
    );
    observer.observe(element);
    return observer.disconnect.bind(observer);
  }, [actor, root, target]);
}

function WorkspaceVersionHistory({ workspace, navigation }: WorkspaceRowProps) {
  const isActive = workspace.id === navigation.activeId;
  const isOpen = isActive && navigation.versionHistoryOpen;
  if (!isOpen) return null;
  return (
    <VersionTree
      activeId={navigation.activeVersionId}
      disabled={navigation.disabled}
      onSelect={navigation.handleVersionSelect}
      versions={navigation.versionItems}
    />
  );
}

function useWorkspaceNavigation() {
  const { send } = AppContext.useActorRef();
  const activeId = AppContext.useSelector((state) => state.context.workspace.id);
  const activeVersionId = AppContext.useSelector((state) => state.context.input.id);
  const versionHistoryOpen = AppContext.useSelector((state) => state.context.versionHistoryOpen);
  const versions = AppContext.useSelector((state) => state.context.versions);
  const canNavigate = AppContext.useSelector((state) => state.can({ type: 'workspace.create' }));
  const { setOpenMobile } = useSidebar();
  const versionItems: VersionTreeItem[] = versions.map((version) => ({
    id: version.id,
    timestamp: version.updatedAt,
    version: version.version,
  }));
  const handleVersionSelect = (versionId: string) => {
    send({ type: 'workspace.load', request: { workspaceId: activeId, versionId } });
    setOpenMobile(false);
  };
  const handleWorkspaceClick = (workspaceId: string) => {
    const isCurrent = workspaceId === activeId;
    if (isCurrent) {
      send({ type: 'version-history.update', open: !versionHistoryOpen });
      return;
    }
    send({ type: 'workspace.load', request: { workspaceId } });
    send({ type: 'version-history.update', open: true });
    setOpenMobile(false);
  };
  const disabled = !canNavigate;
  return {
    activeId,
    activeVersionId,
    disabled,
    versionHistoryOpen,
    versionItems,
    handleVersionSelect,
    handleWorkspaceClick,
  };
}

function WorkspaceSidebarHeader() {
  return (
    <SidebarHeader className="min-h-12 border-b px-4 py-2">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold">m2rd</p>
          <p className="text-[10px] leading-3 text-muted-foreground">mermaid to react diagrams</p>
        </div>
        <CloseSidebarButton />
      </div>
    </SidebarHeader>
  );
}

function CloseSidebarButton() {
  const { isMobile, setOpen, setOpenMobile } = useSidebar();
  const handleClose = () => {
    if (isMobile) {
      setOpenMobile(false);
      return;
    }
    setOpen(false);
  };
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          aria-label="Close sidebar"
          size="icon"
          type="button"
          variant="ghost"
          onClick={handleClose}
        >
          <X aria-hidden="true" className="size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>Close sidebar</TooltipContent>
    </Tooltip>
  );
}

function WorkspaceEmptyState() {
  return (
    <Empty className="p-4 md:p-4">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FileX aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle className="text-sm">{EMPTY_GRAPHS.title}</EmptyTitle>
        <EmptyDescription className="text-xs">{EMPTY_GRAPHS.description}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function WorkspaceCredits() {
  return (
    <SidebarFooter className="shrink-0 items-center gap-3 border-t border-sidebar-border px-2 pt-4 pb-6 text-center text-xs text-muted-foreground">
      <p className="w-full px-6 text-left text-xs leading-5">
        <a
          href={REPOSITORY_URL}
          target="_blank"
          rel="noreferrer"
          className="hover:underline focus-visible:underline"
        >
          m2rd
        </a>{' '}
        {FOOTER_SUPPORTED_DIAGRAMS}
      </p>
      <Separator className="bg-sidebar-border" />
      <WorkspaceCreditLinks />
      <Separator className="bg-sidebar-border" />
      <p className="px-2">
        {APP_VERSION} · {APP_LICENSE} · {CURRENT_YEAR}
      </p>
    </SidebarFooter>
  );
}

function WorkspaceCreditLinks() {
  const tools = OSS_CREDITS.concat(OSS_ADDITIONAL_CREDITS, OSS_FRAMEWORK_CREDITS);
  const credits = tools.map(({ name, href }) => (
    <li key={name}>
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className="hover:underline focus-visible:underline"
      >
        {name}
      </a>
    </li>
  ));
  const coreCredits = credits.slice(0, OSS_CREDITS.length);
  const frameworkStart = OSS_CREDITS.length + OSS_ADDITIONAL_CREDITS.length;
  const additionalCredits = credits.slice(OSS_CREDITS.length, frameworkStart);
  const frameworkCredits = credits.slice(frameworkStart);

  return (
    <ul aria-label="Open-source credits" className="flex flex-col gap-1 px-2 text-foreground">
      <li>
        <ul className="flex justify-center gap-3 whitespace-nowrap">{coreCredits}</ul>
      </li>
      <li>
        <ul className="flex justify-center gap-3 whitespace-nowrap">{additionalCredits}</ul>
      </li>
      <li>
        <ul className="flex justify-center gap-3 whitespace-nowrap">{frameworkCredits}</ul>
      </li>
    </ul>
  );
}
