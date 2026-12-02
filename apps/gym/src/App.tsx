import { useEffect } from 'react'
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import { TabBar } from './components/TabBar'
import { requestPersistentStorage } from './db/storage'
import { Account } from './pages/Account'
import { ActiveWorkout } from './pages/ActiveWorkout'
import { ExerciseDetail } from './pages/ExerciseDetail'
import { Exercises } from './pages/Exercises'
import { Gym } from './pages/Gym'
import { History } from './pages/History'
import { Home } from './pages/Home'
import { TemplateEditor } from './pages/TemplateEditor'
import { Train } from './pages/Train'
import { WorkoutDetail } from './pages/WorkoutDetail'
import { useSyncTriggers } from './sync/useSyncStatus'

// Hash routing (/gym/#/history): the only real addresses are /gym/ and /gym/callback.
export default function App() {
  useEffect(() => {
    void requestPersistentStorage()
  }, [])
  useSyncTriggers()

  return (
    <HashRouter>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/history" element={<History />} />
        <Route path="/history/:id" element={<WorkoutDetail />} />
        <Route path="/train" element={<Train />} />
        <Route path="/workout" element={<ActiveWorkout />} />
        <Route path="/template/:id" element={<TemplateEditor />} />
        <Route path="/gym" element={<Gym />} />
        <Route path="/gym/exercises" element={<Exercises />} />
        <Route path="/gym/exercises/:id" element={<ExerciseDetail />} />
        <Route path="/account" element={<Account />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <TabBar />
    </HashRouter>
  )
}
