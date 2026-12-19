import Constants from 'expo-constants';

// "Tyto 2.5.0, build 31", so a tester can say exactly what they were using.
export function spokenVersion(): string {
  const version = Constants.expoConfig?.version ?? 'unknown';
  const build = Constants.platform?.ios?.buildNumber;
  return `This is Tyto version ${version}${build ? `, build ${build}` : ''}.`;
}
