/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */
import type { IUsageStatisticsRepository } from '#domain/repositories/usageStatistics'
import { getText as i18n } from '#libs/i18n'
import PopupFeatureBlock, {
  type PopupFeatureBlockProps,
} from '#pages/components/PopupFeatureBlock'
import useLocaleVariables from '#pages/hooks/useLocaleVariables'
import useStatsStore from '#pages/hooks/useStatsStore'
import Links from '#pages/links'
import { createStatsStore } from '#pages/stores/StatsStore'
import type { TestableComponent } from '#pages/types/props'
import { V4Statistics } from '#schema'
import { getFullVersion } from '#utils/runtime'
import {
  Box,
  Center,
  ColorProps,
  Flex,
  HStack,
  Icon,
  IconButton,
  Image,
  Link,
  Spacer,
  Stack,
  Text,
  VStack,
} from '@chakra-ui/react'
import React, { memo, useCallback, useEffect, useState } from 'react'
import { BiCoffeeTogo, BiFile } from 'react-icons/bi'
import { FaGithub } from 'react-icons/fa'
import { IoMdSettings } from 'react-icons/io'
import type { IconType } from 'react-icons/lib'
import {
  MdOutlineSentimentDissatisfied,
  MdOutlineSentimentSatisfied,
} from 'react-icons/md'
import { type Storage, runtime, storage, tabs } from 'webextension-polyfill'

const NavBar = () => {
  return (
    <Flex w="100%" px={5} pt={4} pb={2} align="center">
      <HStack spacing={2.5}>
        <Image
          src="assets/icons/icon@32.png"
          alt="Nyxia"
          boxSize="26px"
          borderRadius="md"
        />
        <VStack align="start" spacing={0} lineHeight="1.1">
          <Text
            fontSize="sm"
            fontWeight={700}
            letterSpacing="0.08em"
            color="nyxia.text"
          >
            NYXIA
          </Text>
          <Text fontSize="2xs" color="nyxia.textMuted" letterSpacing="0.04em">
            X 下載器
          </Text>
        </VStack>
      </HStack>
      <Spacer />
      <IconButton
        aria-label="settings"
        variant="ghost"
        bg="rgba(255, 255, 255, 0.05)"
        border="1px solid"
        borderColor="nyxia.border"
        borderRadius="lg"
        color="nyxia.text"
        size="sm"
        _hover={{
          bg: 'rgba(240, 138, 116, 0.16)',
          borderColor: 'rgba(240, 138, 116, 0.4)',
        }}
        _active={{ bg: 'rgba(240, 138, 116, 0.28)' }}
        icon={<Icon boxSize={4} as={IoMdSettings} />}
        onClick={() => runtime.openOptionsPage()}
        data-testid="navbar-options"
      />
    </Flex>
  )
}

export type StatsProps = {
  usageStatisticsRepo: IUsageStatisticsRepository
}

const isStatisticsKey = (key: string): key is keyof V4Statistics => true

const Stats = (props: StatsProps) => {
  const [stats, { criterias, triggerChange }] = useStatsStore(
    createStatsStore({ getStats: async () => props.usageStatisticsRepo.get() })
  )

  useEffect(() => {
    const statsListener: ListenerOf<Storage.Static['onChanged']> = (
      changes,
      _areaName
    ) => {
      if (
        Object.keys(changes).some(
          storageKey => isStatisticsKey(storageKey) && criterias.has(storageKey)
        )
      )
        triggerChange()
    }

    storage.onChanged.addListener(statsListener)
    return () => storage.onChanged.removeListener(statsListener)
  }, [criterias, triggerChange])

  return (
    <Box
      mx={5}
      py={5}
      px={4}
      bg="nyxia.surface"
      border="1px solid"
      borderColor="nyxia.border"
      borderRadius="2xl"
      backdropFilter="blur(16px)"
      boxShadow="0 8px 24px rgba(0, 0, 0, 0.35)"
    >
      <Center>
        <Text
          as="span"
          fontSize={'3.25rem'}
          fontWeight={700}
          lineHeight="1.05"
          color="#f08a74"
          style={{
            backgroundImage: 'linear-gradient(90deg, #f08a74, #ff9f43)',
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
          }}
        >
          {stats.mapBy(props => props.downloadCount)}
        </Text>
      </Center>
      <Center mt={1}>
        <Text
          as="span"
          fontSize={'xs'}
          color="nyxia.textSecondary"
          letterSpacing="0.16em"
          fontWeight={600}
          textTransform="uppercase"
        >
          Downloads
        </Text>
      </Center>
    </Box>
  )
}

type ReactionProps = {
  icon: IconType
  iconColor: ColorProps['color']
  name: string
}

const Reaction = (props: ReactionProps) => (
  <HStack
    spacing={1.5}
    px={3}
    py={1.5}
    bg="rgba(255, 255, 255, 0.04)"
    border="1px solid"
    borderColor="nyxia.border"
    borderRadius="full"
    transition="all 200ms ease"
    _hover={{
      bg: 'rgba(255, 255, 255, 0.09)',
      borderColor: 'nyxia.borderStrong',
    }}
  >
    <Icon color={props.iconColor} boxSize={4} as={props.icon} />
    <Text fontSize="xs" fontWeight={500} color="nyxia.textSecondary">
      {props.name}
    </Text>
  </HStack>
)

const ReactionsBlock = () => {
  return (
    <HStack spacing={2.5} justify="center">
      <Link
        href={Links.store}
        target="_blank"
        _hover={{ textDecoration: 'none' }}
        data-testid="reaction-rate"
      >
        <Reaction
          name={i18n('Rate it', 'popup')}
          iconColor={'brand.green'}
          icon={MdOutlineSentimentSatisfied}
        />
      </Link>
      <Link
        href={Links.issues}
        target="_blank"
        _hover={{ textDecoration: 'none' }}
        data-testid="reaction-report"
      >
        <Reaction
          name={i18n('Report issues', 'popup')}
          iconColor={'brand.red'}
          icon={MdOutlineSentimentDissatisfied}
        />
      </Link>
    </HStack>
  )
}

type FooterActionButtonProps = {
  icon: IconType
  label: string
  info: string
  link: string
  setInfo: (info: string) => void
  infoReseter: () => void
} & TestableComponent

const FooterActionButton = memo((props: FooterActionButtonProps) => {
  return (
    <IconButton
      aria-label={props.label}
      variant="ghost"
      bg="transparent"
      borderRadius="md"
      _hover={{ bg: 'rgba(255, 255, 255, 0.1)', color: 'nyxia.accent' }}
      _active={{ bg: 'rgba(255, 255, 255, 0.18)' }}
      size="sm"
      color="nyxia.textSecondary"
      icon={<Icon boxSize={4} as={props.icon} />}
      onMouseEnter={() => props.setInfo(props.info)}
      onMouseLeave={props.infoReseter}
      onClick={() => tabs.create({ active: true, url: props.link })}
      data-testid={props.testId}
    />
  )
})

const versionName = 'v' + getFullVersion()

const Footer = () => {
  const [info, setInfo] = useState(versionName)
  const resetInfo = useCallback(() => setInfo(versionName), [])

  return (
    <Flex
      bg="rgba(18, 18, 28, 0.92)"
      borderTop="1px solid"
      borderColor="nyxia.border"
      bottom="0"
      w="100%"
      h="46px"
      px={4}
      justify="center"
      align="center"
    >
      <Box fontSize={'xs'} fontWeight={500} ml={1} color="nyxia.textMuted">
        <span data-testid="footer-info">{info}</span>
      </Box>
      <Spacer />
      <HStack spacing={1}>
        <FooterActionButton
          icon={BiFile}
          label="Changelog"
          info={i18n('Changelog', 'popup')}
          link={Links.changelog}
          setInfo={setInfo}
          infoReseter={resetInfo}
          testId="footer-action-changelog"
        />
        <FooterActionButton
          icon={FaGithub}
          label="Github"
          info="Github"
          link={Links.github}
          setInfo={setInfo}
          infoReseter={resetInfo}
          testId="footer-action-github"
        />
        <FooterActionButton
          icon={BiCoffeeTogo}
          label="Donate"
          info={i18n('Buy me a coffee!', 'popup')}
          link={Links.koFi}
          setInfo={setInfo}
          infoReseter={resetInfo}
          testId="footer-action-kofi"
        />
      </HStack>
    </Flex>
  )
}

export type PopupProps = PopupFeatureBlockProps & StatsProps

const Popup = (props: PopupProps) => {
  const baseFontSize = useLocaleVariables({
    fallback: '1rem',
    ja: '0.95rem',
    zh: '0.95rem',
  })

  return (
    <Flex direction="column" h="100%">
      <NavBar />
      <Stack spacing={4} fontSize={baseFontSize} flex={1} pt={2}>
        <Stats usageStatisticsRepo={props.usageStatisticsRepo} />
        <PopupFeatureBlock featureSettingsRepo={props.featureSettingsRepo} />
        <VStack align={'center'} flex="1" justify="center" spacing={3} px={5}>
          <ReactionsBlock />
        </VStack>
        <Footer />
      </Stack>
    </Flex>
  )
}

export default Popup
