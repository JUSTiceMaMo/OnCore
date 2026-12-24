import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, HashRouter } from 'react-router-dom';
import { App } from './App';
import { STATIC_MODE } from './staticMode';
import './styles.css';

const container = document.getElementById('root');
if (!container) throw new Error('Root container #root not found');

const Router = STATIC_MODE ? HashRouter : BrowserRouter;

createRoot(container).render(
  <Router>
    <App />
  </Router>,
);
