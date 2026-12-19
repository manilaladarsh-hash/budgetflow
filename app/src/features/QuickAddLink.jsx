import { useEffect, useRef } from 'react';
import { useStoreActions, useStoreState } from '../state/store.jsx';
import { useNav } from '../state/nav.js';
import { useFeedback } from '../ui/feedback.jsx';
import { decodePack } from '../lib/importpack.js';
import { useMoney } from './shared.jsx';

// Handles links like  #/add?amount=6.45&merchant=Starbucks&card=Amex&auto=1
// (sent by an iPhone Shortcuts "Transaction" automation after Apple Pay).
export default function QuickAddLink() {
  const state = useStoreState();
  const actions = useStoreActions();
  const nav = useNav();
  const { notify } = useFeedback();
  const money = useMoney();
  const stateRef = useRef(state);
  stateRef.current = state;
  const moneyRef = useRef(money);
  moneyRef.current = money;

  useEffect(() => {
    const handlePack = async (hash) => {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/activity`);
      nav.go('activity');
      try {
        const pack = await decodePack(hash);
        const r = actions.importPack(pack);
        const created = r.createdBudgets.length ? ` · ${r.createdBudgets.length} new budgets` : '';
        notify(r.added ? `Added ${r.added} entries${pack.label ? ` from ${pack.label}` : ''}${created}` : 'Everything in that link is already in BudgetFlow', {
          tone: r.added ? 'good' : 'info',
          actionLabel: r.added ? 'Undo' : undefined,
          onAction: () => actions.undoImport(r.batchId),
          duration: 9000
        });
      } catch (err) {
        notify(err.message, { tone: 'bad' });
      }
    };
    const handleAdd = async (hash) => {
      // Swap the link for Home so a refresh doesn't add it twice.
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/home`);
      nav.go('home');
      const { parseQuickAdd, planQuickAdd } = await import('../lib/quickadd.js');
      const request = parseQuickAdd(hash.split('?')[1] || '');
      if (!request) {
        nav.openAdd({ type: 'expense' });
        return;
      }
      const plan = planQuickAdd(request, stateRef.current);
      const fmt = moneyRef.current;
      if (plan.action === 'duplicate') {
        notify(`Already logged ${fmt(request.amount)} at ${request.merchant || 'that merchant'}`, { tone: 'info' });
        return;
      }
      if (plan.action === 'add') {
        actions.addTransactions([plan.transaction]);
        const tx = plan.transaction;
        notify(`${fmt(tx.amount)} at ${tx.description} → ${tx.categoryName}`, {
          actionLabel: 'Change',
          onAction: () => nav.openTransaction(tx),
          duration: 7000
        });
        return;
      }
      if (plan.action === 'skipped') {
        notify(`Not logged: your rule skips ${request.merchant}`, { tone: 'info', actionLabel: 'Log it', onAction: () => nav.openAdd(plan.addOptions) });
        return;
      }
      nav.openAdd(plan.addOptions);
    };
    const handle = () => {
      const hash = window.location.hash;
      if (/^#\/?import\?pack=/.test(hash)) { handlePack(hash); return; }
      if (/^#\/?add(\?|$)/.test(hash)) { handleAdd(hash); }
    };
    handle();
    window.addEventListener('hashchange', handle);
    return () => window.removeEventListener('hashchange', handle);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return null;
}
