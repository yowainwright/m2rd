'use client';

import { useCallback, useEffect } from 'react';
import Image from 'next/image';
import { ChevronDown, Copy, Share, Trash2 } from 'lucide-react';
import { GRAPH_SAMPLES } from '@/app/constants';
import type { GraphDiagramType } from '@/app/graph';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/app/components/ui/dropdown-menu';
import { Button } from '@/app/components/ui/button';
import { Avatar, AvatarFallback, AvatarImage } from '@/app/components/ui/avatar';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/app/components/ui/dialog';
import { InputGroupAddon, InputGroupButton } from '@/app/components/ui/input-group';
import { SidebarTrigger } from '@/app/components/ui/sidebar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/app/components/ui/tooltip';
import { AppContext } from '@/app';
import { getSaveLabel, logAppEvent } from '@/app/utils';
import { useSaveShortcut } from '@/app/hooks/useSaveShortcut';
import { ExportMenu, WorkspaceTitle } from './utils';
import {
  HEADER_LABELS,
  REPOSITORY_URL,
  SAVE_KEY_SHORTCUTS,
  SAVE_SHORTCUT_LABEL,
} from './constants';
import type { ExportMenuProps, SaveControlProps } from './types';

export function WorkspaceHeader() {
  return (
    <header className="grid min-h-12 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 border-b px-2 py-2 sm:px-4">
      <HeaderBrand />
      <HeaderTitle />
      <HeaderActions />
    </header>
  );
}

function HeaderTitle() {
  const actor = AppContext.useActorRef();
  const canSave = AppContext.useSelector((state) => state.can({ type: 'workspace.save' }));
  const saveLabel = AppContext.useSelector(getSaveLabel);
  const handleSave = useCallback(() => {
    const isEditingTitle = actor.getSnapshot().matches({ title: 'editing' });
    if (isEditingTitle) actor.send({ type: 'title.confirm' });
    if (actor.getSnapshot().matches({ title: 'editing' })) return;
    const shouldSave = actor.getSnapshot().can({ type: 'workspace.save' });
    if (!shouldSave) return;
    logAppEvent('workspace.save');
    actor.send({ type: 'workspace.save' });
  }, [actor]);
  useSaveShortcut(handleSave);
  return (
    <div className="col-span-3 row-start-2 flex min-w-0 items-center justify-center gap-2 sm:col-span-1 sm:col-start-2 sm:row-start-1">
      <DiagramTypeControl />
      <WorkspaceTitle>
        <SaveControl canSave={canSave} saveLabel={saveLabel} onSave={handleSave} />
      </WorkspaceTitle>
    </div>
  );
}

function SaveControl({ canSave, saveLabel, onSave }: SaveControlProps) {
  const saveText = saveLabel.toLowerCase();
  return (
    <InputGroupAddon align="inline-end" className="shrink-0">
      <InputGroupButton
        aria-label={saveLabel}
        aria-keyshortcuts={SAVE_KEY_SHORTCUTS}
        className="rounded-sm bg-[#f5f5f5] text-xs font-bold text-foreground hover:bg-accent"
        disabled={!canSave}
        size="xs"
        variant="default"
        onClick={onSave}
      >
        {saveText}
        <span aria-hidden="true">({SAVE_SHORTCUT_LABEL})</span>
      </InputGroupButton>
    </InputGroupAddon>
  );
}

function HeaderActions() {
  const { send } = AppContext.useActorRef();
  const canExport = AppContext.useSelector((state) =>
    state.can({
      type: 'export.start',
      request: { format: 'svg', repeat: 'forever' },
    }),
  );
  const handleExport: ExportMenuProps['onExport'] = (format, repeat) => {
    if (format === 'gif') {
      logAppEvent('translation.read', { format, repeat });
    } else {
      logAppEvent('translation.read', { format });
    }
    send({ type: 'export.start', request: { format, repeat } });
  };
  return (
    <div className="col-start-3 row-start-1 flex items-center gap-1 justify-self-end sm:gap-2">
      <AccountControl />
      <RemoteControl />
      <RemoteCopyControl />
      <RemoteError />
      <DiscardRemoteDialog />
      <ExportMenu canExport={canExport} onExport={handleExport} />
      <DeleteControl />
    </div>
  );
}

function AccountControl() {
  const { send } = AppContext.useActorRef();
  useEffect(() => {
    send({ type: 'remote.account' });
  }, [send]);
  return (
    <DropdownMenu>
      <AccountTrigger />
      <DropdownMenuContent align="end">
        <AccountActions />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AccountTrigger() {
  const account = AppContext.useSelector((state) => state.context.remoteAccount);
  const authorize = { type: 'remote.authorize', resumeSave: false } as const;
  const canSignIn = AppContext.useSelector((state) => state.can(authorize));
  const label = account ? 'GitHub account' : 'Sign in';
  const className = account ? 'h-7 w-7 rounded-full p-0' : 'h-7 px-2';
  const content = account ? <AccountAvatar image={account.image} /> : 'Sign in';
  const disabled = !account && !canSignIn;
  return (
    <DropdownMenuTrigger asChild>
      <Button
        aria-label={label}
        className={className}
        size="sm"
        variant="outline"
        disabled={disabled}
      >
        {content}
      </Button>
    </DropdownMenuTrigger>
  );
}

function AccountAvatar({ image }: { image: string | null }) {
  const source = image ?? undefined;
  return (
    <Avatar className="size-6">
      <AvatarImage src={source} alt="" />
      <AvatarFallback>GH</AvatarFallback>
    </Avatar>
  );
}

function AccountActions() {
  const account = AppContext.useSelector((state) => state.context.remoteAccount);
  if (account) return <AccountSignOut />;
  return <AccountSignIn />;
}

function AccountSignIn() {
  const { send } = AppContext.useActorRef();
  const authorize = { type: 'remote.authorize', resumeSave: false } as const;
  const canSignIn = AppContext.useSelector((state) => state.can(authorize));
  const signIn = () => send(authorize);
  return (
    <DropdownMenuItem disabled={!canSignIn} onSelect={signIn}>
      github signin
    </DropdownMenuItem>
  );
}

function RemoteControl() {
  const { send } = AppContext.useActorRef();
  const account = AppContext.useSelector((state) => state.context.remoteAccount);
  const saving = AppContext.useSelector((state) => state.hasTag('remoteSaving'));
  const canSave = AppContext.useSelector((state) => state.can({ type: 'remote.save' }));
  const share = () => send({ type: 'remote.save' });
  if (!account) return null;
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex shrink-0">
            <Button
              aria-label="Share"
              aria-busy={saving}
              disabled={!canSave}
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              type="button"
              onClick={share}
            >
              <Share aria-hidden="true" className="size-4" />
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent>share</TooltipContent>
      </Tooltip>
      <RemoteFeedback />
    </>
  );
}

function RemoteCopyControl() {
  const { send } = AppContext.useActorRef();
  const pending = AppContext.useSelector((state) => state.hasTag('remoteCopyPending'));
  const canCopy = AppContext.useSelector((state) => state.can({ type: 'remote.copy' }));
  const visible = pending && canCopy;
  const copy = () => send({ type: 'remote.copy' });
  if (!visible) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          aria-label="Copy saved link"
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={copy}
        >
          <Copy aria-hidden="true" className="size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent>copy saved link</TooltipContent>
    </Tooltip>
  );
}

function DiscardRemoteControl() {
  const { send } = AppContext.useActorRef();
  const hasDraft = AppContext.useSelector((state) => state.context.remoteDraft !== null);
  const canDiscard = AppContext.useSelector((state) => state.can({ type: 'remote.discard' }));
  if (!hasDraft) return null;
  const discard = () => send({ type: 'remote.discard' });
  return (
    <Button variant="outline" disabled={!canDiscard} onClick={discard}>
      Discard pending save…
    </Button>
  );
}

function DiscardRemoteDialog() {
  const { send } = AppContext.useActorRef();
  const open = AppContext.useSelector((state) => state.matches({ remote: 'confirmingDiscard' }));
  const cancel = () => send({ type: 'remote.discard.cancel' });
  const confirm = () => send({ type: 'remote.discard.confirm' });
  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) cancel();
  };
  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Discard pending GitHub save?</DialogTitle>
          <DialogDescription>
            GitHub may already have saved this graph. Saving again may create a duplicate. Your
            edits stay in the editor, and existing GitHub saves will remain.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={cancel}>
            Keep pending save
          </Button>
          <Button onClick={confirm}>Discard pending save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AccountSignOut() {
  const { send } = AppContext.useActorRef();
  const canSignOut = AppContext.useSelector((state) => state.can({ type: 'remote.signOut' }));
  const signOut = () => send({ type: 'remote.signOut' });
  return (
    <DropdownMenuItem disabled={!canSignOut} onSelect={signOut}>
      signout
    </DropdownMenuItem>
  );
}

function RemoteFeedback() {
  const saving = AppContext.useSelector((state) => state.hasTag('remoteSaving'));
  if (!saving) return null;
  return (
    <span role="status" className="sr-only">
      link generating
    </span>
  );
}

function RemoteError() {
  const { send } = AppContext.useActorRef();
  const error = AppContext.useSelector((state) => state.context.remoteError);
  const operationError = AppContext.useSelector((state) => state.context.operationError);
  const copyFailed = AppContext.useSelector((state) => state.matches({ remote: 'copyFailed' }));
  const discarding = AppContext.useSelector(
    (state) =>
      state.matches({ remote: 'confirmingDiscard' }) || state.matches({ remote: 'discarding' }),
  );
  const hidden = !error || Boolean(operationError) || discarding;
  if (hidden) return null;
  const title = copyFailed ? 'Link not copied' : 'GitHub error';
  const message = copyFailed
    ? `Your graph was shared, but its link could not be copied. ${error}`
    : error;
  const dismiss = () => send({ type: 'remote.dismiss' });
  const handleOpenChange = (open: boolean) => {
    if (!open) dismiss();
  };
  return (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription role="alert">{message}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DiscardRemoteControl />
          <RemoteRetry />
          <Button variant="outline" onClick={dismiss}>
            Dismiss
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RemoteRetry() {
  const { send } = AppContext.useActorRef();
  const copyFailed = AppContext.useSelector((state) => state.matches({ remote: 'copyFailed' }));
  const hasDraft = AppContext.useSelector((state) => state.context.remoteDraft !== null);
  const type = copyFailed ? 'remote.copy' : 'remote.save';
  const canRetry = AppContext.useSelector((state) => state.can({ type }));
  const canShowRetry = hasDraft || copyFailed;
  if (!canShowRetry) return null;
  const label = copyFailed ? 'Copy saved link' : 'Retry GitHub save';
  const retry = () => send({ type });
  return (
    <Button disabled={!canRetry} onClick={retry}>
      {label}
    </Button>
  );
}

function DeleteControl() {
  const { send } = AppContext.useActorRef();
  const canDelete = AppContext.useSelector((state) => state.can({ type: 'workspace.delete' }));
  const handleDelete = () => {
    logAppEvent('workspace.delete');
    send({ type: 'workspace.delete' });
  };

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex shrink-0">
          <Button
            aria-label={HEADER_LABELS.delete}
            className="h-7 w-7"
            disabled={!canDelete}
            size="icon"
            type="button"
            variant="ghost"
            onClick={handleDelete}
          >
            <Trash2 aria-hidden="true" className="size-4" />
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent>{HEADER_LABELS.delete}</TooltipContent>
    </Tooltip>
  );
}

function HeaderBrand() {
  return (
    <div className="flex shrink-0 items-center gap-2">
      <SidebarTrigger className="[&>svg]:size-4" title={HEADER_LABELS.sidebar} />
      <h1 className="text-xl leading-none font-bold">{HEADER_LABELS.title}</h1>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button asChild className="h-7 w-7" size="icon" variant="ghost">
            <a
              aria-label={HEADER_LABELS.repository}
              href={REPOSITORY_URL}
              target="_blank"
              rel="noreferrer"
            >
              <Image
                src="/m2rd/github.svg"
                alt=""
                width={16}
                height={16}
                className="size-4 dark:invert"
              />
            </a>
          </Button>
        </TooltipTrigger>
        <TooltipContent>{HEADER_LABELS.repository}</TooltipContent>
      </Tooltip>
    </div>
  );
}

function DiagramTypeControl() {
  const selected = AppContext.useSelector(
    (state) => state.context.translation.diagramType ?? 'flowchart',
  );
  const label = GRAPH_SAMPLES[selected].label;
  const canNavigate = AppContext.useSelector((state) => state.can({ type: 'workspace.create' }));
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              aria-label={`${HEADER_LABELS.diagramType}: ${label}`}
              className="h-7 shrink-0 gap-1 px-2 text-xs font-normal"
              disabled={!canNavigate}
              size="sm"
              type="button"
              variant="ghost"
            >
              {label}
              <ChevronDown aria-hidden="true" className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{HEADER_LABELS.diagramType}</TooltipContent>
      </Tooltip>
      <DiagramTypeOptions />
    </DropdownMenu>
  );
}

function DiagramTypeOptions() {
  const { send } = AppContext.useActorRef();
  const openGraph = (sample: GraphDiagramType) => {
    logAppEvent('workspace.create');
    send({ type: 'workspace.create', sample });
  };
  const items = Object.values(GRAPH_SAMPLES).map(({ diagramType, label }) => (
    <DropdownMenuItem key={diagramType} className="text-xs" onSelect={() => openGraph(diagramType)}>
      {label}
    </DropdownMenuItem>
  ));
  return <DropdownMenuContent align="start">{items}</DropdownMenuContent>;
}
