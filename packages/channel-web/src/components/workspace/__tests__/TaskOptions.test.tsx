import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TaskDeleteDialog } from '../TaskOptions';
import { useState } from 'react';
import { HTTP_SESSION_ENDED } from '@/lib/http';
import { routineApi, RoutineApiError } from '@/lib/routines';
vi.mock('@/lib/routines', async original => ({...(await original<typeof import('@/lib/routines')>()), routineApi:{remove:vi.fn()}}));
beforeEach(()=>{vi.resetAllMocks();vi.spyOn(console,'warn').mockImplementation(()=>{});vi.mocked(routineApi.remove).mockResolvedValue({deleted:true,cleanupPending:false});});
function show(over: { canPauseInstead?: boolean; repeat?: boolean; revision?: string } = {}) {
 const handlers={onWriteSucceeded:vi.fn(),onDeleted:vi.fn(),onRefresh:vi.fn(),onPauseInstead:vi.fn(),onOpenChange:vi.fn()};
 const tree=(revision:string)=> <TaskDeleteDialog open agentId="a" routineId="opaque-r1" name="Tidy <b>notes</b>" revision={revision}
  repeat={over.repeat ?? false} canPauseInstead={over.canPauseInstead ?? true} {...handlers} />;
 const view=render(tree(over.revision ?? 'rev-1'));
 return {...view,...handlers,rerenderRevision:(revision:string)=>view.rerender(tree(revision))};
}
const deleteButton=()=>screen.getByRole('button',{name:'Delete task'});
describe('the task delete confirm (⋯ › Delete task…)',()=>{
 it('asks once, by name, as text, and offers Pause instead',()=>{
  const h=show();
  expect(screen.getByRole('dialog',{name:'Delete “Tidy <b>notes</b>”?'})).toBeInTheDocument();
  expect(document.querySelector('[role="dialog"] b')).toBeNull();
  expect(screen.getByText('It leaves Tasks and no new check-ins will start. A check-in that’s already running may finish.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Pause instead'}));
  expect(h.onPauseInstead).toHaveBeenCalledOnce();
  expect(routineApi.remove).not.toHaveBeenCalled();
 });
 it('a task that isn’t running has no Pause instead; a Repeat job speaks of runs',()=>{
  show({canPauseInstead:false,repeat:true});
  expect(screen.queryByRole('button',{name:'Pause instead'})).toBeNull();
  expect(screen.getByText('It leaves Tasks and no new runs will start. A run that’s already going may finish.')).toBeInTheDocument();
 });
 it('retries an uncertain deletion with the same request and announces the landed write',async()=>{
  const h=show(); vi.mocked(routineApi.remove).mockRejectedValueOnce(new RoutineApiError(500));
  fireEvent.click(deleteButton());
  expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t confirm the task was deleted. Try again, and it won’t happen twice.');
  expect(h.onDeleted).not.toHaveBeenCalled();
  // A newer read doesn't change a request that may already have landed.
  h.rerenderRevision('rev-2');
  fireEvent.click(deleteButton());
  await waitFor(()=>expect(h.onDeleted).toHaveBeenCalledOnce());
  expect(vi.mocked(routineApi.remove).mock.calls[0]![0]).toEqual(vi.mocked(routineApi.remove).mock.calls[1]![0]);
  expect(vi.mocked(routineApi.remove).mock.calls[0]![0]).toMatchObject({agentId:'a',routineId:'opaque-r1',expectedRevision:'rev-1'});
  expect(h.onWriteSucceeded).toHaveBeenCalledOnce();
 });
 it('allows Cancel after a confirmed refusal and never announces a deletion',async()=>{
  const h=show();vi.mocked(routineApi.remove).mockRejectedValueOnce(new RoutineApiError(403));
  fireEvent.click(deleteButton());
  expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t delete this task.');
  expect(screen.getByRole('button',{name:'Cancel'})).toBeEnabled();
  fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
  expect(h.onOpenChange).toHaveBeenCalledWith(false);
  expect(h.onDeleted).not.toHaveBeenCalled();expect(h.onWriteSucceeded).not.toHaveBeenCalled();
 });
 it('a revision conflict asks for a re-read, and the next press is a new request against it',async()=>{
  const h=show();vi.mocked(routineApi.remove).mockRejectedValueOnce(new RoutineApiError(409,'revision-conflict'));
  fireEvent.click(deleteButton());
  expect(await screen.findByRole('alert')).toHaveTextContent('This task changed while you had it open.');
  expect(h.onRefresh).toHaveBeenCalledOnce();
  h.rerenderRevision('rev-2');
  fireEvent.click(deleteButton());
  await waitFor(()=>expect(h.onDeleted).toHaveBeenCalledOnce());
  const [first,second]=vi.mocked(routineApi.remove).mock.calls.map(call=>call[0]);
  expect(second!.expectedRevision).toBe('rev-2');
  expect(second!.requestId).not.toBe(first!.requestId);
 });
 it('can’t be dismissed while the delete is on its way',async()=>{
  let resolve!:()=>void;vi.mocked(routineApi.remove).mockImplementationOnce(()=>new Promise(r=>{resolve=()=>r({deleted:true,cleanupPending:false});}));
  const h=show();
  fireEvent.click(deleteButton());
  expect(deleteButton()).toHaveAttribute('aria-busy','true');
  expect(screen.getByRole('button',{name:'Cancel'})).toBeDisabled();
  expect(screen.getByRole('button',{name:'Pause instead'})).toBeDisabled();
  fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'});
  expect(h.onOpenChange).not.toHaveBeenCalled();
  await act(async()=>resolve());
  expect(h.onDeleted).toHaveBeenCalledOnce();
 });
 it('Pause instead sits in the body with its hint, and is disabled while the delete is in flight and while an unconfirmed request is open',async()=>{
  let reject!:(e:unknown)=>void;vi.mocked(routineApi.remove).mockImplementationOnce(()=>new Promise((_,r)=>{reject=r;})).mockRejectedValueOnce(new RoutineApiError(403));
  show();
  const pause=screen.getByRole('button',{name:'Pause instead'});
  // The body, not the footer: the footer holds only Cancel and the confirm.
  const body=pause.closest('fieldset');
  expect(body).not.toBeNull();
  expect(body).toHaveTextContent('Just need it to stop for a while? Pause it instead.');
  expect(body).not.toContainElement(deleteButton());
  expect(body).not.toContainElement(screen.getByRole('button',{name:'Cancel'}));
  expect(pause).toBeEnabled();
  fireEvent.click(deleteButton());
  expect(screen.getByRole('button',{name:'Pause instead'})).toBeDisabled();
  // Nobody could confirm it: the task may be gone, so Pause instead stays off.
  await act(async()=>reject(new RoutineApiError(503)));
  expect(await screen.findByRole('alert')).toHaveTextContent('We couldn’t confirm the task was deleted.');
  expect(screen.getByRole('button',{name:'Pause instead'})).toBeDisabled();
  // The retry is answered (a refusal): the request is over, and Pause instead comes back.
  fireEvent.click(deleteButton());
  await screen.findByText(/You may not manage this agent’s tasks any more/);
  await waitFor(()=>expect(screen.getByRole('button',{name:'Pause instead'})).toBeEnabled());
 });
 it('a second press while the delete is in flight sends nothing',async()=>{
  let resolve!:()=>void;vi.mocked(routineApi.remove).mockImplementationOnce(()=>new Promise(r=>{resolve=()=>r({deleted:true,cleanupPending:false});}));
  const h=show();
  fireEvent.click(deleteButton());
  fireEvent.click(deleteButton());
  fireEvent.keyDown(deleteButton(),{key:'Enter'});
  expect(routineApi.remove).toHaveBeenCalledOnce();
  await act(async()=>resolve());
  expect(routineApi.remove).toHaveBeenCalledOnce();
  expect(h.onWriteSucceeded).toHaveBeenCalledOnce();
  expect(h.onDeleted).toHaveBeenCalledOnce();
 });
 it('announces success after unmount without navigating the former page',async()=>{
  const h=show();let resolve!:()=>void;vi.mocked(routineApi.remove).mockImplementationOnce(()=>new Promise(r=>{resolve=()=>r({deleted:true,cleanupPending:false});}));
  fireEvent.click(deleteButton());h.unmount();
  await act(async()=>resolve());expect(h.onWriteSucceeded).toHaveBeenCalledOnce();expect(h.onDeleted).not.toHaveBeenCalled();
 });
 describe('closing and reopening',()=>{
  /** The page's side: it holds the dialog's open state, as TaskPage does. */
  function Harness({onPauseInstead}:{onPauseInstead:()=>void}){
   const [open,setOpen]=useState(true);
   return <>
    <button type="button" onClick={()=>setOpen(true)}>Delete task…</button>
    <TaskDeleteDialog open={open} onOpenChange={setOpen} agentId="a" routineId="opaque-r1" name="Tidy" revision="rev-1"
     repeat={false} canPauseInstead onPauseInstead={onPauseInstead} onWriteSucceeded={vi.fn()} onDeleted={vi.fn()} onRefresh={vi.fn()} />
   </>;
  }
  const reopen=async()=>{fireEvent.click(screen.getByRole('button',{name:'Delete task…'}));return screen.findByRole('dialog');};
  it.each([
   ['Cancel',()=>fireEvent.click(screen.getByRole('button',{name:'Cancel'}))],
   ['Escape',()=>fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'})],
  ])('%s closes it, and it reopens without the last failure',async(_,close)=>{
   vi.mocked(routineApi.remove).mockRejectedValueOnce(new RoutineApiError(403));
   render(<Harness onPauseInstead={vi.fn()}/>);
   fireEvent.click(deleteButton());
   expect(await screen.findByRole('alert')).toBeInTheDocument();
   close();
   await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
   const dialog=await reopen();
   expect(dialog.querySelector('[role="alert"]')).toBeNull();
  });
  it('a delete nobody could confirm keeps Pause instead off, even after Cancel and reopening, until it’s answered',async()=>{
   vi.mocked(routineApi.remove).mockRejectedValueOnce(new RoutineApiError(503)).mockRejectedValueOnce(new RoutineApiError(403));
   render(<Harness onPauseInstead={vi.fn()}/>);
   fireEvent.click(deleteButton());
   await screen.findByRole('alert');
   expect(screen.getByRole('button',{name:'Pause instead'})).toBeDisabled();
   fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
   await waitFor(()=>expect(screen.queryByRole('dialog')).toBeNull());
   await reopen();
   // The delete may have happened: pausing it would only confuse it.
   expect(screen.getByRole('button',{name:'Pause instead'})).toBeDisabled();
   // Its retry is answered with a refusal: the request is over, and Pause instead comes back.
   fireEvent.click(deleteButton());
   await screen.findByRole('alert');
   await waitFor(()=>expect(screen.getByRole('button',{name:'Pause instead'})).toBeEnabled());
  });
 });
 it.each([
  [401, HTTP_SESSION_ENDED, false],
  [404, 'This task isn’t available anymore. It may have been deleted.', true],
  [403, 'We couldn’t delete this task. You may not manage this agent’s tasks any more.', true],
  [400, 'We couldn’t delete this task just now. Try again.', true],
 ])('a %i says why in its own words',async(status,text,destructive)=>{
  show();vi.mocked(routineApi.remove).mockRejectedValueOnce(new RoutineApiError(status));
  fireEvent.click(deleteButton());
  // A failure interrupts (alert); an ended session is neutral news (status).
  const note=await screen.findByRole(destructive?'alert':'status');
  expect(note).toHaveTextContent(text);
  expect(screen.queryByRole(destructive?'status':'alert')).not.toBeInTheDocument();
 });
});
