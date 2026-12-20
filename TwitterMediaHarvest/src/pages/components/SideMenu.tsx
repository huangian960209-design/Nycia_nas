/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */
import { getText as i18n } from '#libs/i18n'
import { Path } from '#pages/routes'
import type { TestableComponent } from '#pages/types/props'
import { getFullVersion } from '#utils/runtime'
import { HamburgerIcon } from '@chakra-ui/icons'
import {
  Badge,
  Box,
  Flex,
  HStack,
  Icon,
  IconButton,
  Image,
  Link,
  Text,
  VStack,
  useBoolean,
  useBreakpointValue,
} from '@chakra-ui/react'
import React from 'react'
import type { IconType } from 'react-icons'
import {
  BiCog,
  BiExtension,
  BiHistory,
  BiInfoCircle,
  BiPulse,
  BiSlider,
} from 'react-icons/bi'
import { Link as RouterLink, useLocation } from 'react-router-dom'

interface MenuItemProps extends TestableComponent {
  name: string
  target: string
  icon: IconType
  closeMenu: () => void
}

const NavItem = (props: MenuItemProps) => {
  const location = useLocation()
  const isActive = location.pathname === props.target

  return (
    <Link
      to={props.target}
      as={RouterLink}
      onClick={props.closeMenu}
      _hover={{ textDecoration: 'none' }}
      data-testid={props.testId}
      mx={3}
    >
      <HStack
        spacing={3}
        px={4}
        py={2.5}
        borderRadius="lg"
        bg={isActive ? 'rgba(240, 138, 116, 0.14)' : 'transparent'}
        border="1px solid"
        borderColor={isActive ? 'rgba(240, 138, 116, 0.35)' : 'transparent'}
        color={isActive ? '#f08a74' : 'nyxia.textSecondary'}
        fontWeight={isActive ? 600 : 500}
        fontSize="0.95rem"
        transition="all 200ms ease"
        _hover={{
          bg: isActive
            ? 'rgba(240, 138, 116, 0.18)'
            : 'rgba(255, 255, 255, 0.06)',
          color: isActive ? '#f08a74' : 'nyxia.text',
        }}
      >
        <Icon as={props.icon} boxSize={4} />
        <Text>{props.name}</Text>
      </HStack>
    </Link>
  )
}

type NavProps = {
  closeMenu: () => void
}

const Nav = ({ closeMenu }: NavProps) => {
  return (
    <VStack spacing={1.5} align="normal">
      <NavItem
        name={i18n('General', 'options:sideMenu')}
        target={Path.General}
        icon={BiCog}
        closeMenu={closeMenu}
        testId="nav-item-general"
      />
      <NavItem
        name={i18n('Features', 'options:sideMenu')}
        target={Path.Features}
        icon={BiSlider}
        closeMenu={closeMenu}
        testId="nav-item-features"
      />
      <NavItem
        name={i18n('Integrations', 'options:sideMenu')}
        target={Path.Integrations}
        icon={BiExtension}
        closeMenu={closeMenu}
        testId="nav-item-integrations"
      />
      <NavItem
        name={i18n('History', 'options:sideMenu')}
        target={Path.History}
        icon={BiHistory}
        closeMenu={closeMenu}
        testId="nav-item-history"
      />
      <NavItem
        name={i18n('Diagnostics', 'options:sideMenu')}
        target={Path.Diagnostics}
        icon={BiPulse}
        closeMenu={closeMenu}
        testId="nav-item-diagnostics"
      />
      <NavItem
        name={i18n('About', 'options:sideMenu')}
        target={Path.About}
        icon={BiInfoCircle}
        closeMenu={closeMenu}
        testId="nav-item-about"
      />
    </VStack>
  )
}

const SideMenu = () => {
  const menuWidth = '256px'
  const [isActive, setActive] = useBoolean(false)

  return (
    <>
      <Box pos="fixed" top={0} zIndex={'overlay'}>
        <Flex
          pos={'fixed'}
          top={0}
          bg={'nyxia.sidebar'}
          borderBottom="1px solid"
          borderColor="nyxia.border"
          backdropFilter="blur(14px)"
          width={'full'}
          display={useBreakpointValue({
            base: 'inherit',
            lg: 'none',
          })}
        >
          <IconButton
            aria-label="Side menu"
            size={'lg'}
            variant="ghost"
            bg="transparent"
            color="nyxia.text"
            _hover={{ bg: 'rgba(255, 255, 255, 0.06)' }}
            _active={{ bg: 'rgba(255, 255, 255, 0.16)' }}
            icon={<HamburgerIcon />}
            onClick={() => setActive.on()}
            data-testid="side-menu-burger"
          />
        </Flex>
        <Box
          height={'full'}
          width={'full'}
          pos={'fixed'}
          bg={'blackAlpha.600'}
          style={{ transition: 'background 300ms' }}
          hidden={!isActive}
          onClick={() => setActive.off()}
          data-testid="side-menu-dimmed"
        ></Box>
      </Box>
      <Flex
        direction="column"
        width={menuWidth}
        bg="nyxia.sidebar"
        backdropFilter="blur(18px)"
        left={useBreakpointValue({
          base: isActive ? '0px' : `-${menuWidth}`,
          lg: '0px',
        })}
        borderRight={useBreakpointValue({
          base: 'unset',
          lg: '1px solid rgba(255, 255, 255, 0.08)',
        })}
        top="0"
        position={['fixed', 'fixed', 'fixed', 'relative', 'relative']}
        height={'full'}
        zIndex={'modal'}
        style={{
          transition: 'left 200ms',
        }}
        overflowX={'hidden'}
        overflowY={'auto'}
        flexShrink={0}
      >
        <Box px={6} pt={8} pb={7}>
          <HStack spacing={3}>
            <Image
              src="assets/icons/icon@48.png"
              alt="Nyxia"
              boxSize="36px"
              borderRadius="lg"
            />
            <VStack align="start" spacing={0.5} lineHeight="1.15">
              <Text
                fontSize="md"
                fontWeight={700}
                letterSpacing="0.08em"
                color="nyxia.text"
              >
                NYXIA
              </Text>
              <Text fontSize="xs" color="nyxia.textMuted">
                X 下載器
              </Text>
            </VStack>
          </HStack>
          <Badge
            mt={4}
            px={2}
            py={0.5}
            borderRadius="full"
            bg="rgba(255, 255, 255, 0.06)"
            color="nyxia.textSecondary"
            fontSize="2xs"
            fontWeight={500}
            textTransform="none"
          >
            v{getFullVersion()}
          </Badge>
        </Box>
        <Nav closeMenu={setActive.off} />
      </Flex>
    </>
  )
}

export default SideMenu
