Pod::Spec.new do |s|
  s.name           = 'TytoHaptics'
  s.version        = '1.0.0'
  s.summary        = 'Core Haptics patterns that also play while Tyto is listening'
  s.description    = 'Core Haptics patterns that also play while the microphone is recording.'
  s.homepage       = 'https://tyto-landing.vercel.app'
  s.license        = 'Proprietary'
  s.author         = 'Tyto'
  s.source         = { :path => '.' }
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'AVFoundation', 'CoreHaptics'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  # Relative to this file, which already sits in ios/.
  s.source_files   = '**/*.{h,m,swift}'
end
