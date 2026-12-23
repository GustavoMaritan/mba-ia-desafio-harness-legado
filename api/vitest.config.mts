import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // bcrypt em máquina lenta ou ocupada passa dos 5s padrão e derrubaria a G3 sem motivo
    testTimeout: 20_000,
  },
})
