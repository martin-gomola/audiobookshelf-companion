import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { BrowserRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it } from 'vitest'

import App from './App'
import { ToastProvider } from './components/Toast'

describe('App', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('renders the server onboarding screen when no server is configured', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </ToastProvider>
      </QueryClientProvider>,
    )

    expect(screen.getByRole('heading', { name: /audiobookshelf companion/i })).toBeInTheDocument()
    expect(screen.getByLabelText(/server url/i)).toBeInTheDocument()
  })
})
