import type { ReactNode } from 'react';

import { transportSettingsStyles as styles } from './transport-settings-styles.js';

export const SettingsHeader = ({
  title,
  description,
  children,
}: {
  readonly title: string;
  readonly description: string;
  readonly children?: ReactNode;
}) => (
  <header style={styles.header}>
    <div style={styles.heading}>
      <h3 style={styles.title}>{title}</h3>
      <p style={styles.description}>{description}</p>
    </div>
    {children}
  </header>
);
