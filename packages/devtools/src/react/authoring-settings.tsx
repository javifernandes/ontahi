import { authoringDialectPreference } from '@ontahi/language-codemirror';
import { useSyncExternalStore } from 'react';

import { SettingsHeader } from './settings-header.js';
import { transportSettingsStyles as styles } from './transport-settings-styles.js';

export const AuthoringSettings = () => {
  const dialect =
    useSyncExternalStore(
      authoringDialectPreference.subscribe,
      authoringDialectPreference.getSnapshot,
      authoringDialectPreference.getServerSnapshot,
    ) ?? 'ts';
  return (
    <section aria-label='Language preferences' style={styles.root}>
      <SettingsHeader
        title='Authoring language'
        description='Set the default dialect for Ontahí editors on this browser origin. Console can override it locally.'
      />
      <div style={styles.routeGrid}>
        <label style={styles.route}>
          <span style={styles.routeIcon} aria-hidden='true'>
            Tx
          </span>
          <span style={styles.routeCopy}>
            <strong style={styles.routeLabel}>Preferred dialect</strong>
            <small style={styles.routeDescription}>
              Valid drafts convert without running. Incomplete drafts stay in their original
              dialect.
            </small>
          </span>
          <select
            aria-label='Preferred dialect'
            value={dialect}
            style={styles.select}
            onChange={event =>
              authoringDialectPreference.set(
                event.target.value === 'declarative' ? 'declarative' : 'ts',
              )
            }
          >
            <option value='ts'>TS-like</option>
            <option value='declarative'>Declarative</option>
          </select>
        </label>
      </div>
    </section>
  );
};
