const { withAppBuildGradle } = require('@expo/config-plugins');

const MARKER = '// @nexus/packaging-excludes';

const EXCLUDED_RESOURCES = [
  'META-INF/DEPENDENCIES',
  'META-INF/LICENSE',
  'META-INF/LICENSE.txt',
  'META-INF/NOTICE',
  'META-INF/NOTICE.txt',
];

function buildGroovyBlock() {
  const entries = EXCLUDED_RESOURCES.map((item) => `                '${item}'`).join(',\n');
  return [
    `    ${MARKER}`,
    '    packaging {',
    '        resources {',
    '            excludes += [',
    entries,
    '            ]',
    '        }',
    '    }',
  ].join('\n');
}

function buildKotlinBlock() {
  const entries = EXCLUDED_RESOURCES.map((item) => `                "${item}"`).join(',\n');
  return [
    `    ${MARKER}`,
    '    packaging {',
    '        resources {',
    '            excludes.addAll(listOf(',
    entries,
    '            ))',
    '        }',
    '    }',
  ].join('\n');
}

/**
 * Idempotent Expo config plugin that excludes duplicate META-INF license/notice files
 * (commonly pulled in by com.tom-roush:pdfbox-android) from android/app/build.gradle.
 */
function withNexusAndroidPackaging(config) {
  return withAppBuildGradle(config, (modConfig) => {
    const contents = modConfig.modResults.contents;
    if (contents.includes(MARKER)) {
      return modConfig;
    }

    const isKotlin = modConfig.modResults.language === 'kt';
    const block = isKotlin ? buildKotlinBlock() : buildGroovyBlock();

    const androidBlockPattern = /android\s*\{/;
    if (!androidBlockPattern.test(contents)) {
      throw new Error(
        'withNexusAndroidPackaging: Could not locate `android {` block in android/app/build.gradle.',
      );
    }

    modConfig.modResults.contents = contents.replace(
      androidBlockPattern,
      (match) => `${match}\n${block}\n`,
    );

    return modConfig;
  });
}

module.exports = withNexusAndroidPackaging;
