import './App.css';
import MapViewport from './MapViewport';
import { VttEngineBridgeProvider } from './vtt/VttEngineContext';

function App() {
  return (
    <VttEngineBridgeProvider>
      <div className="App">
        <MapViewport />
      </div>
    </VttEngineBridgeProvider>
  );
}

export default App;
