-- Les ALTER sont rejouables après une interruption avant l’écriture du journal Drizzle.
ALTER TABLE `ventes`
  ADD COLUMN IF NOT EXISTS `client_snapshot` json,
  ADD COLUMN IF NOT EXISTS `cle_operation` char(36),
  ADD COLUMN IF NOT EXISTS `empreinte_operation` char(64),
  ADD UNIQUE INDEX IF NOT EXISTS `uq_ventes_cle_operation` (`cle_operation`);
--> statement-breakpoint
ALTER TABLE `livraisons`
  DROP FOREIGN KEY IF EXISTS `livraisons_commande_id_commandes_id_fk`,
  ADD CONSTRAINT `fk_livraisons_commande`
    FOREIGN KEY IF NOT EXISTS `fk_livraisons_commande` (`commande_id`)
    REFERENCES `commandes` (`id`) ON DELETE RESTRICT;
