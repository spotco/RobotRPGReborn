import './styles.css';
import { CombatBrowserController } from './combat/presentation/combat-controller';

CombatBrowserController.boot().catch((err) => {
  console.error('Failed to boot Tactical Combat v3:', err);
});
