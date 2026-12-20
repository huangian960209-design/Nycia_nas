/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */
import type { ISettingsRepository } from '#domain/repositories/settings'
import { getText as i18n } from '#libs/i18n'
import useFeatureSettings from '#pages/hooks/useFeatureSettings'
import type { FeatureSettings } from '#schema'
import { FeatureSwitch } from './controls/featureControls'
import { Box, Stack } from '@chakra-ui/react'
import React, { memo } from 'react'

export type PopupFeatureBlockProps = {
  featureSettingsRepo: ISettingsRepository<FeatureSettings>
}

const PopupFeatureBlock = memo((props: PopupFeatureBlockProps) => {
  const [featureSettings, toggler] = useFeatureSettings(
    props.featureSettingsRepo
  )

  return (
    <Box
      mx={5}
      px={4}
      py={3.5}
      bg="nyxia.surface"
      border="1px solid"
      borderColor="nyxia.border"
      borderRadius="xl"
      backdropFilter="blur(16px)"
    >
      <Stack direction={'column'} spacing={3} justify="center">
        <FeatureSwitch
          isOn={featureSettings.autoRevealNsfw}
          handleChange={toggler.nsfw}
          labelContent={i18n('Auto-Reveal NSFW', 'popup')}
        />
        <FeatureSwitch
          isOn={featureSettings.includeVideoThumbnail}
          handleChange={toggler.thumbnail}
          labelContent={i18n('Video thumbnail', 'popup')}
        />
      </Stack>
    </Box>
  )
})

export default PopupFeatureBlock
