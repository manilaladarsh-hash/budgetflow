import { Component } from 'react';
import { createBackup, downloadFile } from '../lib/backup.js';
import { loadState } from '../lib/storage.js';

// Last-resort screen: never leaves the user with a blank page, and always
// offers a way to get their data out.
export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('BudgetFlow crashed', error, info);
  }

  download = () => {
    try {
      const data = createBackup(loadState());
      downloadFile(`budgetflow-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data, null, 2), 'application/json');
    } catch (e) {
      alert('Could not create a backup.');
    }
  };

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="min-h-dvh flex items-center justify-center p-6 bg-bg text-ink">
        <div className="max-w-sm w-full bg-surface border border-line rounded-[22px] p-6 shadow-elevated text-center">
          <p className="eyebrow mb-1.5">Recovery</p>
          <h1 className="font-serif-display text-[26px] font-semibold text-ink leading-tight">Something went wrong</h1>
          <p className="text-[14px] text-muted mt-2.5 leading-relaxed">Your data is still saved on this device. You can reload, or download a backup first.</p>
          <div className="grid gap-2.5 mt-6">
            <button
              type="button"
              className="press h-11 rounded-[14px] bg-brand-grad text-brand-fg shadow-brand font-semibold"
              onClick={() => window.location.reload()}
            >
              Reload
            </button>
            <button
              type="button"
              className="press h-11 rounded-[14px] bg-surface-2 border border-line hover:bg-surface-3 text-ink font-semibold"
              onClick={this.download}
            >
              Download backup
            </button>
          </div>
          <p className="font-mono-num text-[11.5px] text-subtle bg-surface-2 border border-line rounded-[12px] px-3 py-2 mt-5 text-left break-words">
            {String(this.state.error?.message || this.state.error)}
          </p>
        </div>
      </div>
    );
  }
}
