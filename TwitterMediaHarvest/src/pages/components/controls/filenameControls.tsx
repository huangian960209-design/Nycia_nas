/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/.
 */
import type { TestableComponent } from '#pages/types/props'
import { DragHandleIcon } from '@chakra-ui/icons'
import { Box, HStack, Tag, TagCloseButton } from '@chakra-ui/react'
import { useSortable } from '@dnd-kit/sortable'
import React, { memo } from 'react'

type PatternTokenProps = {
  tokenName: string
  isOn: boolean
  handleChange: (state: boolean) => void
} & TestableComponent

export const PatternToken = memo(
  ({ tokenName, isOn, handleChange, testId }: PatternTokenProps) => (
    <Box
      px={3}
      py={1}
      fontSize={'sm'}
      fontWeight={'medium'}
      color={isOn ? '#4ecdc4' : '#e4e4e7'}
      borderRadius={'full'}
      bg={isOn ? 'rgba(78, 205, 196, 0.18)' : 'rgba(255, 255, 255, 0.06)'}
      border="1px solid"
      borderColor={
        isOn ? 'rgba(78, 205, 196, 0.45)' : 'rgba(255, 255, 255, 0.1)'
      }
      cursor="pointer"
      onClick={() => handleChange(!isOn)}
      userSelect={'none'}
      transition="all 180ms ease"
      _hover={{
        bg: isOn ? 'rgba(78, 205, 196, 0.28)' : 'rgba(255, 255, 255, 0.12)',
      }}
      data-testid={testId}
    >
      {tokenName}
    </Box>
  )
)

type SortablePatternTokenProps = {
  token: string
  name: string
  handleRemove: () => void
} & TestableComponent

export const SortablePatternToken = memo(
  ({ token, name, handleRemove, testId }: SortablePatternTokenProps) => {
    const {
      attributes,
      listeners,
      setNodeRef,
      transform,
      transition,
      isDragging,
    } = useSortable({
      id: token,
    })

    return (
      <Tag
        ref={setNodeRef}
        {...attributes}
        size="md"
        transition={transition}
        fontSize="sm"
        fontWeight="medium"
        borderRadius="full"
        color="#f4f4f5"
        bg="rgba(240, 138, 116, 0.18)"
        border="1px solid rgba(240, 138, 116, 0.4)"
        px={3}
        py={1}
        userSelect="none"
        transform={
          transform
            ? `translate3d(${transform.x}px, ${transform.y}px, 0)`
            : undefined
        }
        cursor={isDragging ? 'grabbing' : 'grab'}
        opacity={isDragging ? 0.65 : 1}
        zIndex={isDragging ? 1 : 0}
        data-testid={testId}
      >
        <HStack spacing={2} {...listeners}>
          <DragHandleIcon
            boxSize={2.5}
            color={'#f08a74'}
            data-testid={testId + '-handle'}
          />
          <>{name}</>
        </HStack>
        <TagCloseButton
          color="#f4f4f5"
          onClick={handleRemove}
          data-testid={testId + '-close'}
        />
      </Tag>
    )
  }
)
