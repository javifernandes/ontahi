import { randomUUID } from 'node:crypto';

import { createPool } from 'mysql2/promise';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';

export const startMysqlTestDatabase = async ({ isolated = false } = {}) => {
  let container: StartedTestContainer | undefined;
  let uri = process.env.ONTAHI_MYSQL_TEST_URL;
  if (!uri) {
    const password = randomUUID();
    container = await new GenericContainer('mysql:8.4')
      .withEnvironment({ MYSQL_ROOT_PASSWORD: password, MYSQL_DATABASE: 'ontahi' })
      .withExposedPorts(3306)
      .withHealthCheck({
        test: [
          'CMD-SHELL',
          'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysqladmin ping -h 127.0.0.1 -uroot --silent',
        ],
        interval: 1000,
        timeout: 3000,
        retries: 60,
      })
      .withWaitStrategy(Wait.forHealthCheck())
      .withStartupTimeout(120_000)
      .start();
    uri = `mysql://root:${password}@${container.getHost()}:${container.getMappedPort(3306)}/ontahi`;
  }
  if (isolated && !container) {
    const database = `ontahi_test_${randomUUID().replaceAll('-', '')}`;
    const admin = createPool(uri);
    try {
      await admin.query('CREATE DATABASE ??', [database]);
    } catch (cause) {
      await admin.end();
      throw cause;
    }
    const url = new URL(uri);
    url.pathname = `/${database}`;
    const pool = createPool(url.toString());
    return {
      pool,
      close: async () => {
        try {
          await pool.end();
          await admin.query('DROP DATABASE ??', [database]);
        } finally {
          await admin.end();
        }
      },
    };
  }
  const pool = createPool(uri);
  return {
    pool,
    close: async () => {
      await pool.end();
      await container?.stop();
    },
  };
};
