# Where a call's sound goes and the proximity sensor on the iPhone (ADR 0298): a local Expo module, linked by
# `expo prebuild` from apps/mobile/modules.
Pod::Spec.new do |s|
  s.name           = 'CallAudio'
  s.version        = '1.0.0'
  s.summary        = 'Where the sound of a call goes, and the screen dark at the ear.'
  s.description    = s.summary
  s.license        = 'AGPL-3.0-only'
  s.author         = 'agentes.chat'
  s.homepage       = 'https://agentes.chat'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/agentes-chat/agentes-chat.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
