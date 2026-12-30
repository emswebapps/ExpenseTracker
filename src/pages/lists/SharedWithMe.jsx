import { useState, useCallback, useEffect, useMemo } from 'react';
import { Users, ChevronDown, ChevronRight, X } from 'lucide-react';
import { auth } from '../../firebase';
import { submitListOp } from '../../utils/firestoreSync';
import { applyOps, pruneOverlay, isFinishedItem } from './shareOps';
import { GuestBoard } from '../SharedList';

/**
 * Lists other people have shared into this account.
 *
 * The point of this section is that there is no link to keep. Somebody picked
 * you from their share sheet, and their list turns up here next to your own.
 *
 * It renders the same board a link guest gets, deliberately. What a non-owner
 * may do to a list is already settled — add, tick off, retitle, re-date, and
 * nothing else — and it is settled in one place, `listOps.js`, which the
 * function enforces. Reusing the board keeps this screen honest about those
 * limits instead of offering buttons the server would refuse.
 *
 * Edits are optimistic for the same reason they are in the guest view: the op
 * goes to Firestore and is applied locally at the same moment, so a ticked box
 * ticks now rather than when the function has caught up. The overlay is dropped
 * once the mirror comes back carrying the change.
 */
export function SharedWithMe({ shares, myName }) {
  if (!shares || shares.length === 0) return null;

  return (
    <div style={{ padding: '0 1rem', marginBottom: '1rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
        <Users size={14} style={{ color: 'var(--accent-text)' }} />
        <span style={{ fontSize: '0.75rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--muted)' }}>
          Shared with me
        </span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        {shares.map((share) => (
          <SharedCard key={share.token} share={share} myName={myName} />
        ))}
      </div>
    </div>
  );
}

function SharedCard({ share, myName }) {
  const [open, setOpen] = useState(false);
  const [overlay, setOverlay] = useState([]);
  const [error, setError] = useState(null);

  const list = share.list || {};
  const mirrorItems = useMemo(() => share.items || [], [share.items]);

  // Drop overlay entries the mirror has caught up with, or a change gets
  // counted twice once the function's result comes back.
  useEffect(() => {
    setOverlay((ops) => (ops.length === 0 ? ops : pruneOverlay(ops, mirrorItems, Date.now(), list.type)));
  }, [mirrorItems, list.type]);

  const items = useMemo(
    () => applyOps(mirrorItems, overlay, list.id, list.type),
    [mirrorItems, overlay, list.id, list.type],
  );

  const send = useCallback(async (op) => {
    const full = {
      ...op,
      by: myName || 'Someone',
      uid: auth.currentUser?.uid || '',
      at: Date.now(),
    };
    if (op.type === 'toggle') full.wasDone = op.wasDone === true;
    setOverlay((ops) => [...ops, full]);
    setError(null);
    try {
      await submitListOp(share.token, {
        type: full.type,
        itemId: full.itemId,
        ...(full.fields ? { fields: full.fields } : {}),
        by: full.by,
        uid: full.uid,
        at: full.at,
      });
    } catch (err) {
      // Showing a task that was refused is worse than showing none — the
      // person walks away thinking it is on the list.
      setOverlay((ops) => ops.filter((o) => o !== full));
      setError(
        err.code === 'permission-denied'
          ? 'That change was refused — the owner may have paused this share.'
          : err.message || 'Could not save that change.',
      );
    }
  }, [myName, share.token]);

  const outstanding = items.filter((i) => !i.header && !isFinishedItem(i, list.type)).length;

  return (
    <div style={{ backgroundColor: 'var(--surface)', border: '1px solid var(--border)', borderRadius: '1rem', overflow: 'hidden' }}>
      <button
        onClick={() => setOpen(!open)}
        style={{ width: '100%', display: 'flex', alignItems: 'center', gap: '0.625rem', padding: '0.875rem 1rem', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left' }}
      >
        {open ? <ChevronDown size={16} style={{ color: 'var(--muted)', flexShrink: 0 }} /> : <ChevronRight size={16} style={{ color: 'var(--muted)', flexShrink: 0 }} />}
        <div style={{ flex: 1, minWidth: 0 }}>
          <p style={{ fontWeight: 700, color: 'var(--text)', fontSize: '0.9375rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {list.name || 'Shared list'}
          </p>
          <p style={{ fontSize: '0.75rem', color: 'var(--muted)', marginTop: '0.125rem' }}>
            {outstanding === 0 ? 'Nothing outstanding' : outstanding === 1 ? '1 item left' : `${outstanding} items left`}
          </p>
        </div>
      </button>

      {error && (
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem', margin: '0 1rem 0.75rem', padding: '0.625rem 0.75rem', borderRadius: '0.75rem', backgroundColor: 'rgba(244,63,94,0.1)', border: '1px solid rgba(244,63,94,0.35)' }}>
          <p style={{ fontSize: '0.8125rem', flex: 1, color: 'var(--text)' }}>{error}</p>
          <button onClick={() => setError(null)} style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer', padding: 0 }}>
            <X size={15} />
          </button>
        </div>
      )}

      {open && (
        <div style={{ borderTop: '1px solid var(--border)' }}>
          <GuestBoard list={list} items={items} onSend={send} />
        </div>
      )}
    </div>
  );
}
