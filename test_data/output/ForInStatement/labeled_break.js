var obj1 = {
  a: 1,
  b: 2,
  c: 3
};
var obj2 = {
  x: 10,
  y: 20,
  z: 30
};

var result = 0;

outer: {
  {
    {
      {
        result++;
      }
      {
        result++;
      }
      {
        result++;
      }
    }
  }
  {
    {
      {
        result++;
      }
    }
  }
}
4;
