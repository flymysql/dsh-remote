// 0.4.1-alpha.1 defaults to PTC and hides the legacy standard preset.
// Select the native registry only inside the disposable acceptance profile.
export function agentPresetPatch(version, ptc = process.env.IT_AGENT_PTC === '1') {
  if (version !== '0.4.1-alpha.1' || ptc) return ''
  return '- id: agent-preset-registry\n  config:\n    legacyEnabled: true\n    default: standard\n'
}
