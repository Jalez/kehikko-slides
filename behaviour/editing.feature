Feature: Working on a deck together
  Background:
    Given I have a two-slide talk open
    When the agent changes the second heading to "Results"

  @UC-SLIDES-1
  Scenario: Only the requested slide changes
    Then reopening the deck shows "Results" after my original slide and notes

  @UC-SLIDES-2
  Scenario: Saving an old copy does not undo the agent's work
    When I save my open copy with a different heading
    Then the save reports a conflict with the latest deck
    And reopening the deck shows "Results" after my original slide and notes
