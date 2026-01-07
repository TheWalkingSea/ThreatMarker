var outer = 10;
var captureOuter = () => {
  return outer + 5;
};

var result1 = (captureOuter(), 15);
15;

var makeMultiplier = function (factor) {
  var multiply = n => n * factor;
  return multiply(7);
};

var result2 = (makeMultiplier(3), 21);
21;

var createAdder = x => {
  var y = 10;
  var add = z => {
    return x + y + z;
  };
  return add(5);
};

var result3 = (createAdder(20), 35);
35;
