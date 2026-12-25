import { NavLink, Outlet } from 'react-router-dom';

const LINKS = [
  { to: '/', label: 'Chat', end: true },
  { to: '/documents/upload', label: 'Upload Documents', end: false },
  { to: '/documents/ask', label: 'Ask Documents', end: false },
  { to: '/documents/ask-langchain', label: 'Ask (LangChain)', end: false },
  { to: '/data/ask', label: 'Ask Data', end: false },
  { to: '/assistant', label: 'Assistant', end: true },
  { to: '/assistant-langchain', label: 'Assistant (LangChain)', end: false },
  { to: '/assistant-langgraph', label: 'Assistant (LangGraph)', end: false },
  { to: '/assistant-memory', label: 'Assistant (memory)', end: false },
  { to: '/assistant-approval', label: 'Assistant (approval)', end: false },
  { to: '/assistant-planner', label: 'Assistant (planner)', end: false },
  { to: '/assistant-recovery', label: 'Assistant (recovery)', end: false },
  { to: '/assistant-investigation', label: 'Assistant (investigation)', end: false },
  { to: '/logs', label: 'AI Logs', end: false },
];

export default function Layout() {
  return (
    <div className='flex h-screen'>
      <nav aria-label='Main' className='flex w-56 shrink-0 flex-col gap-1 border-r bg-white p-3'>
        <div className='mb-4 px-2 text-lg font-bold text-blue-700'>cjai</div>
        {LINKS.map((l) => (
          <NavLink
            key={l.to}
            to={l.to}
            end={l.end}
            className={({ isActive }) =>
              `rounded-md px-3 py-2 text-sm ${
                isActive
                  ? 'bg-blue-50 font-medium text-blue-700'
                  : 'text-gray-700 hover:bg-gray-100'
              }`
            }
          >
            {l.label}
          </NavLink>
        ))}
      </nav>
      <div className='min-w-0 flex-1 overflow-auto'>
        <Outlet />
      </div>
    </div>
  );
}
