// Single production entry: real API runtimes first, accepted presentation last.
import './prototype-runtime.js';
import './container-resource-runtime.js';
import './studio/workspace.css';
import './studio/developer-tools.css';
import './studio/workspace-polish.css';
import './studio/automation-refinements.css';
import './studio/record-layout.css';
import './studio/portal-refinements.css';
import './studio/workspace-navigation.css';
import './studio/workspace-experience.js';
import './studio/review-rules.css';
import {mountReviewRules} from './studio/review-rules.js';
window.mountReviewRules=mountReviewRules;
