/** @jest-environment <rootDir>/src/__mocks__/jsdomCanvasEnvironment.js */
import { createElement } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { createTheme, ThemeProvider } from '@mui/material/styles'
import { CheckboxList } from './CheckboxList'

const theme = createTheme()
const canonical = 'external_source__gainsight."user"'
const legacy = 'external_source__gainsight.user'
const choices = [{ name: canonical }, { name: legacy }, { name: 'public.stores' }]
const picker = (props) => createElement(ThemeProvider, { theme }, createElement(CheckboxList, props))

test('renders an imported user selection once and saves canonical names when edited', async () => {
    const onSelect = jest.fn()
    render(picker({ value: JSON.stringify([legacy]), loadOptions: async () => choices, onSelect }))
    expect((await screen.findByRole('checkbox', { name: canonical })).checked).toBe(true)
    expect(screen.queryByText(/Not in this database any more/)).toBeNull()
    expect(screen.queryByRole('checkbox', { name: legacy })).toBeNull()
    expect(screen.getByText('1 of 2 ticked. Queries that read anything else are refused.')).toBeTruthy()
    expect(onSelect).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Tick all' }))
    expect(JSON.parse(onSelect.mock.calls.at(-1)[0])).toEqual([canonical, 'public.stores'])
    fireEvent.click(screen.getByRole('checkbox', { name: canonical }))
    expect(JSON.parse(onSelect.mock.calls.at(-1)[0])).toEqual(['public.stores'])
})

test('keeps a saved restriction through a failed refresh and reconciles it after retry', async () => {
    const onSelect = jest.fn()
    const loadOptions = jest
        .fn()
        .mockResolvedValueOnce([{ name: 'error', label: 'Could not list tables and views' }])
        .mockResolvedValueOnce(choices)
    render(picker({ value: JSON.stringify([legacy]), loadOptions, onSelect }))
    expect((await screen.findByRole('checkbox', { name: legacy })).checked).toBe(true)
    expect(screen.getByText('Saved selection kept. Retry to check this table or view.')).toBeTruthy()
    expect(screen.queryByText(/Not in this database any more/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect((await screen.findByRole('checkbox', { name: canonical })).checked).toBe(true)
    expect(screen.queryByRole('checkbox', { name: legacy })).toBeNull()
    expect(onSelect).not.toHaveBeenCalled()
})

test('respects updated saved values and quoted case-sensitive relation identities', async () => {
    const loadOptions = async () => [{ name: 'public."user"' }, { name: 'public."User"' }]
    const onSelect = jest.fn()
    const { rerender } = render(picker({ value: JSON.stringify(['PUBLIC.User']), loadOptions, onSelect }))
    expect((await screen.findByRole('checkbox', { name: 'public."user"' })).checked).toBe(true)
    expect(screen.getByRole('checkbox', { name: 'public."User"' }).checked).toBe(false)
    rerender(picker({ value: JSON.stringify(['public."User"']), loadOptions, onSelect }))
    expect(screen.getByRole('checkbox', { name: 'public."user"' }).checked).toBe(false)
    expect(screen.getByRole('checkbox', { name: 'public."User"' }).checked).toBe(true)
    expect(onSelect).not.toHaveBeenCalled()
})

test('preserves genuinely missing selections when a known quoted relation is unticked', async () => {
    const onSelect = jest.fn()
    render(picker({ value: JSON.stringify([legacy, 'public.gone']), loadOptions: async () => choices, onSelect }))
    await screen.findByRole('checkbox', { name: canonical })
    expect(screen.getByRole('checkbox', { name: 'public.gone' }).checked).toBe(true)
    expect(screen.getByText('Not in this database any more. Untick to remove it.')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: canonical }))
    expect(JSON.parse(onSelect.mock.calls.at(-1)[0])).toEqual(['public.gone'])
})
