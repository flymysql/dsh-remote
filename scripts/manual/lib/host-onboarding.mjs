// On a clean profile, DSH loads the preview notice asynchronously. Opening a
// panel before that load finishes can unmount it when the notice appears.
export async function finishHostOnboarding(page) {
  const windows = process.platform === 'win32'
  async function shown(locator, timeout) {
    try {
      await locator.waitFor({ state: 'visible', timeout })
      return true
    } catch (error) {
      // Older hosts can omit any of these prompts. Never mask click errors.
      if (error.name !== 'TimeoutError') throw error
      return false
    }
  }
  for (const [name, timeout] of [['继续', 8000], ['稍后配置', 5000]]) {
    const control = page.getByRole('button', { name, exact: true })
    if (await shown(control, windows ? 30000 : timeout)) {
      await control.click()
      await control.waitFor({ state: 'hidden' })
    }
  }
  const intro = page.getByRole('dialog', { name: '开始使用', exact: true })
  if (await shown(intro, 8000)) {
    await intro.getByRole('button', { name: '关闭', exact: true }).click()
    await intro.waitFor({ state: 'hidden' })
  }
}
