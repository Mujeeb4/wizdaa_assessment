import type { Config } from 'jest';
import { resolve } from 'path';

const config: Config = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: resolve(__dirname),
  testMatch: ['<rootDir>/test/e2e/**/*.e2e-spec.ts'],
  transform: {
    '^.+\\.(t|j)s$': ['ts-jest', { tsconfig: resolve(__dirname, 'tsconfig.json') }],
  },
  testEnvironment: 'node',
  verbose: true,
  testTimeout: 30000,
};

export default config;
