/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */
import { getText as i18n } from '#libs/i18n'
import Links from '#pages/links'
import { StarIcon } from '@chakra-ui/icons'
import { Box, Button, HStack, Link, Text } from '@chakra-ui/react'
import React from 'react'
import { BiCoffeeTogo } from 'react-icons/bi'

const FootBar = () => {
  return (
    <Box
      position={'sticky'}
      bottom={0}
      width={'full'}
      fontSize="sm"
      px={4}
      py={3}
      bg="rgba(14, 14, 22, 0.9)"
      backdropFilter="blur(14px)"
      borderTop="1px solid"
      borderColor="nyxia.border"
    >
      <HStack justify={'center'} spacing={4} flexWrap="wrap">
        <Text color="nyxia.textSecondary">
          {i18n('Do you like Media Harvest?', 'options:footBar:text')}
        </Text>
        <Link href={Links.store} _hover={{ textDecoration: 'none' }} isExternal>
          <Button
            size="sm"
            bg="rgba(240, 138, 116, 0.16)"
            color="#f08a74"
            border="1px solid"
            borderColor="rgba(240, 138, 116, 0.4)"
            _hover={{ bg: 'rgba(240, 138, 116, 0.26)' }}
            rightIcon={<StarIcon boxSize={3} />}
            data-testid="rate-button"
          >
            {i18n('Rate it', 'options:footBar:button')}
          </Button>
        </Link>
        <Text color="nyxia.textMuted">
          {i18n('or', 'options:footBar:text')}
        </Text>
        <Link href={Links.koFi} _hover={{ textDecoration: 'none' }} isExternal>
          <Button
            size="sm"
            bg="rgba(255, 255, 255, 0.06)"
            color="nyxia.text"
            border="1px solid"
            borderColor="nyxia.borderStrong"
            _hover={{ bg: 'rgba(255, 255, 255, 0.12)' }}
            rightIcon={<BiCoffeeTogo />}
            data-testid="coffee-button"
          >
            {i18n('Buy me a coffee', 'options:footBar:button')}
          </Button>
        </Link>
      </HStack>
    </Box>
  )
}

export default FootBar
