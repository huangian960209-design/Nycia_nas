/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */
import useLocaleVariables from '#pages/hooks/useLocaleVariables'
import type { TestableComponent } from '#pages/types/props'
import { InfoIcon, WarningTwoIcon } from '@chakra-ui/icons'
import {
  Box,
  FormControl,
  FormHelperText,
  FormLabel,
  HStack,
  Icon,
  SlideFade,
  Stack,
  Switch,
  Text,
} from '@chakra-ui/react'
import type { JSX } from 'react'
import React, { useId } from 'react'

type FeatureSwitchProps = {
  isOn: boolean
  handleChange: () => void
  labelContent: string
}

export const FeatureSwitch = ({
  isOn,
  handleChange,
  labelContent,
}: FeatureSwitchProps) => {
  const controlId = useId()
  const switchMb = useLocaleVariables({
    fallback: 'unset',
    ja: '2px !important',
    zh: '2px !important',
  })
  return (
    <HStack>
      <FormLabel
        htmlFor={controlId}
        mb="0"
        flex={1}
        cursor="pointer"
        fontSize={'inherit'}
        color="nyxia.text"
        fontWeight={500}
        data-testid="feature-switch-label"
        textTransform={'capitalize'}
      >
        {labelContent}
      </FormLabel>
      <Switch
        id={controlId}
        isChecked={isOn}
        onChange={handleChange}
        mb={switchMb}
        data-testid="feature-switch"
      />
    </HStack>
  )
}

export type HelperMessage = {
  type: 'info' | 'error'
  content: string
}

type HelperTextProps = {
  message?: HelperMessage
}

const HelperText = ({ message }: HelperTextProps) => {
  if (!message) return <> </>
  const color = message.type === 'info' ? 'brand.green' : 'brand.red'
  const icon = message.type === 'info' ? InfoIcon : WarningTwoIcon
  return (
    <>
      <SlideFade offsetY={'10px'} in={Boolean(message)} reverse={true}>
        <HStack mt={1}>
          <Icon as={icon} color={color} boxSize={3.5} />
          <FormHelperText
            m={0}
            color={color}
            fontSize="sm"
            data-testid="feature-switch-helper-text"
          >
            {message.content}
          </FormHelperText>
        </HStack>
      </SlideFade>
    </>
  )
}

export interface RichFeatureSwithProps extends TestableComponent {
  name: string
  desc: string | JSX.Element
  isOn: boolean
  handleClick?: () => void
  isDisable?: boolean
  message?: HelperMessage | undefined
  children?: JSX.Element
  cursor?: 'default' | 'pointer'
}

export const RichFeatureSwitch = ({
  name,
  desc,
  isOn,
  handleClick,
  isDisable,
  message,
  children,
  cursor = 'pointer',
  testId,
}: RichFeatureSwithProps) => {
  const id = useId()
  return (
    <FormControl label={name} isDisabled={isDisable} data-testid={testId}>
      <FormLabel
        htmlFor={id}
        cursor={isDisable ? 'not-allowed' : cursor}
        marginInlineEnd={0}
        mb={0}
        fontSize={'1em'}
        data-testid="feature-switch-label"
      >
        <HStack
          spacing={6}
          p={5}
          bg="nyxia.surface"
          border="1px solid"
          borderColor="nyxia.border"
          borderRadius="xl"
          backdropFilter="blur(14px)"
          _hover={{
            bg: isDisable ? 'nyxia.surface' : 'nyxia.surfaceHover',
            borderColor: isDisable ? 'nyxia.border' : 'nyxia.borderStrong',
          }}
          transition="all 200ms ease"
        >
          <Stack flex={1} spacing={1.5}>
            <Text
              fontSize={'1.05rem'}
              fontWeight={600}
              lineHeight={'short'}
              color="nyxia.text"
              textTransform={'capitalize'}
            >
              {name}
            </Text>
            <Text fontSize="0.875rem" color={'nyxia.textSecondary'}>
              {desc}
            </Text>
            <HelperText message={message} />
            {children && <Box pt={2}>{children}</Box>}
          </Stack>
          {handleClick && (
            <Box alignSelf={'flex-start'} pt={0.5}>
              <Switch
                id={id}
                isChecked={isOn}
                onChange={handleClick}
                size={'md'}
                data-testid="feature-switch"
              />
            </Box>
          )}
        </HStack>
      </FormLabel>
    </FormControl>
  )
}
